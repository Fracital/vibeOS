/*
 * NT 5.1 (Windows XP SP1) Exabyte Tape Library Medium Changer Driver
 * (exabyte.sys / drivers/storage/mcd/drivers/exabyte) core model detection,
 * volume tag normalizer/validator, Mode Page 0x1D address map parser/encoder,
 * SCSI CDB builders, element status helpers, exception mapping, and move
 * permission matrix ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/mcd/drivers/exabyte/exabyte.h:
 *       EXABYTE_210 (1), EXABYTE_220 (2), EXABYTE_440 (3), EXABYTE_480 (4),
 *       EXABYTE_10 (5), EXABYTE_SERIAL_NUMBER_LENGTH (10),
 *       EXABYTE_DEVICE_CAP_EXTENSION (4), EXA_NO_ELEMENT (0xFFFF),
 *       EXA_ELEMENT_DESCRIPTOR layout, EXB_ADSENSE_* / EXB_ADSENSEQUAL_*.
 *   - drivers/storage/mcd/drivers/exabyte/exabyte.c:
 *       ChangerInitialize() INQUIRY ProductId matching (EXB-440, EXB-480,
 *       EXB-210, EXB-220, EXB-10e) and EVPD page 0x80 skip for EXABYTE_10;
 *       ChangerGetParameters() Features0 / LockUnlockCapabilities /
 *       PositionCapabilities / MoveFrom* / ExchangeFrom* / cleaner slot /
 *       magazine size (10) / barcode scanner bit (VendorSpecific[19] & 1);
 *       ChangerSetAccess() door / IEPort / keypad control & IEPort extend
 *       (0x40) / retract (0x80) overloading MOVE MEDIUM;
 *       ChangerGetElementStatus() descriptor flags & EXABYTE_10 exception
 *       remap to ERROR_INIT_STATUS_NEEDED;
 *       ChangerInitializeElementStatus() SCSIOP_INIT_ELEMENT_RANGE (0xE7);
 *       ChangerExchangeMedium() returning STATUS_INVALID_DEVICE_REQUEST;
 *       ChangerQueryVolumeTags() action SEARCH_PRI_NO_SEQ (0x5),
 *       SCSIOP_SEND_VOLUME_TAG (0xB6), SCSIOP_REQUEST_VOL_ELEMENT (0xB5);
 *       ExaBuildAddressMapping(), MapExceptionCodes(), ElementOutOfRange().
 *   - drivers/storage/mcd/drivers/exabyte/exabyte.inf:
 *       Supported model list (Exabyte 210/220/440/480/10e/10h).
 *   - public/ddk/inc/scsi.h:
 *       MODE_PAGE_ELEMENT_ADDRESS (0x1D), MODE_PAGE_TRANSPORT_GEOMETRY (0x1E),
 *       MODE_PAGE_DEVICE_CAPABILITIES (0x1F), SCSIOP_INIT_ELEMENT_STATUS (0x07),
 *       SCSIOP_MODE_SENSE (0x1A), SCSIOP_POSITION_TO_ELEMENT (0x2B),
 *       SCSIOP_MOVE_MEDIUM (0xA5), SCSIOP_REQUEST_VOL_ELEMENT (0xB5),
 *       SCSIOP_SEND_VOLUME_TAG (0xB6), SCSIOP_READ_ELEMENT_STATUS (0xB8),
 *       SCSIOP_INIT_ELEMENT_RANGE (0xE7).
 *   - public/ddk/inc/ntddchgr.h:
 *       MAX_VOLUME_ID_SIZE (36), MAX_VOLUME_TEMPLATE_SIZE (40),
 *       ELEMENT_TYPE (AllElements=0 .. ChangerMaxElement=7),
 *       CHANGER_* Features0 bits, CHANGER_TO_* bits, LOCK_UNLOCK_* bits,
 *       ERROR_LABEL_* / ERROR_SLOT_NOT_PRESENT / ERROR_DRIVE_NOT_INSTALLED /
 *       ERROR_INIT_STATUS_NEEDED / ERROR_UNHANDLED_ERROR,
 *       SEARCH_PRI_NO_SEQ (0x5).
 *
 * Note on SCSI opcodes: per real NT 5.1 scsi.h:1511-1512 and exabyte.c,
 * SCSIOP_REQUEST_VOL_ELEMENT is 0xB5 and SCSIOP_SEND_VOLUME_TAG is 0xB6.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 exabyte.h model IDs ---- */

#define EXABYTE_UNKNOWN                 0U
#define EXABYTE_210                     1U
#define EXABYTE_220                     2U
#define EXABYTE_440                     3U
#define EXABYTE_480                     4U
#define EXABYTE_10                      5U
/* Extended ID for EXB-120 (not in NT 5.1 exabyte.h). */
#define EXABYTE_120                     6U

#define EXABYTE_SERIAL_NUMBER_LENGTH    10U
#define EXABYTE_DEVICE_CAP_EXTENSION    4U
#define EXA_NO_ELEMENT                  0xFFFFU
#define EXA_MAGAZINE_SIZE               10U

/* ---- NT 5.1 ntddchgr.h element types ---- */

#define ELEM_ALL                        0U
#define ELEM_TRANSPORT                  1U
#define ELEM_SLOT                       2U
#define ELEM_IEPORT                     3U
#define ELEM_DRIVE                      4U
#define ELEM_DOOR                       5U
#define ELEM_KEYPAD                     6U
#define ELEM_MAX                        7U

/* ---- NT 5.1 ntddchgr.h volume tag constants ---- */

#define MAX_VOLUME_ID_SIZE              36U
#define MAX_VOLUME_TEMPLATE_SIZE        40U
#define SEARCH_PRI_NO_SEQ               0x05U

/* ---- NT 5.1 scsi.h mode pages and opcodes ---- */

#define MODE_PAGE_ELEMENT_ADDRESS       0x1DU
#define MODE_PAGE_TRANSPORT_GEOMETRY    0x1EU
#define MODE_PAGE_DEVICE_CAPABILITIES   0x1FU
#define MODE_PAGE_1D_HEADER_LEN         2U
#define MODE_PAGE_1D_BODY_LEN           0x12U
#define MODE_PAGE_1D_TOTAL_LEN          20U

#define SCSIOP_INIT_ELEMENT_STATUS      0x07U
#define SCSIOP_MODE_SENSE               0x1AU
#define SCSIOP_POSITION_TO_ELEMENT      0x2BU
#define SCSIOP_MOVE_MEDIUM              0xA5U
#define SCSIOP_REQUEST_VOL_ELEMENT      0xB5U
#define SCSIOP_SEND_VOLUME_TAG          0xB6U
#define SCSIOP_READ_ELEMENT_STATUS      0xB8U
#define SCSIOP_INIT_ELEMENT_RANGE       0xE7U

/* ---- NT 5.1 ntddchgr.h Features0 bits ---- */

#define CHANGER_BAR_CODE_SCANNER_INSTALLED  0x00000001U
#define CHANGER_INIT_ELEM_STAT_WITH_RANGE   0x00000002U
#define CHANGER_CLOSE_IEPORT                0x00000004U
#define CHANGER_OPEN_IEPORT                 0x00000008U
#define CHANGER_STATUS_NON_VOLATILE         0x00000010U
#define CHANGER_CLEANER_SLOT                0x00000040U
#define CHANGER_LOCK_UNLOCK                 0x00000080U
#define CHANGER_CARTRIDGE_MAGAZINE          0x00000100U
#define CHANGER_MEDIUM_FLIP                 0x00000200U
#define CHANGER_POSITION_TO_ELEMENT         0x00000400U
#define CHANGER_DRIVE_CLEANING_REQUIRED     0x00010000U
#define CHANGER_PREDISMOUNT_EJECT_REQUIRED  0x00020000U
#define CHANGER_VOLUME_IDENTIFICATION       0x00100000U
#define CHANGER_VOLUME_SEARCH               0x00200000U
#define CHANGER_SERIAL_NUMBER_VALID         0x04000000U
#define CHANGER_DEVICE_REINITIALIZE_CAPABLE 0x08000000U
#define CHANGER_KEYPAD_ENABLE_DISABLE       0x10000000U

/* ---- NT 5.1 ntddchgr.h MoveFrom / PositionCapabilities bits ---- */

#define CHANGER_TO_TRANSPORT            0x01U
#define CHANGER_TO_SLOT                 0x02U
#define CHANGER_TO_IEPORT               0x04U
#define CHANGER_TO_DRIVE                0x08U

/* ---- NT 5.1 ntddchgr.h LockUnlockCapabilities bits ---- */

#define LOCK_UNLOCK_IEPORT              0x01U
#define LOCK_UNLOCK_DOOR                0x02U
#define LOCK_UNLOCK_KEYPAD              0x04U

/* ---- NT 5.1 ntddchgr.h element status flags & exception codes ---- */

#define ELEMENT_STATUS_FULL             0x00000001U
#define ELEMENT_STATUS_EXCEPT           0x00000004U
#define ELEMENT_STATUS_ACCESS           0x00000008U
#define ELEMENT_STATUS_LUN_VALID        0x00001000U
#define ELEMENT_STATUS_ID_VALID         0x00002000U
#define ELEMENT_STATUS_NOT_BUS          0x00008000U
#define ELEMENT_STATUS_INVERT           0x00400000U
#define ELEMENT_STATUS_SVALID           0x00800000U
#define ELEMENT_STATUS_PVOLTAG          0x10000000U

#define ERROR_LABEL_UNREADABLE          0x00000001U
#define ERROR_LABEL_QUESTIONABLE        0x00000002U
#define ERROR_SLOT_NOT_PRESENT          0x00000004U
#define ERROR_DRIVE_NOT_INSTALLED       0x00000008U
#define ERROR_INIT_STATUS_NEEDED        0x00000011U
#define ERROR_UNHANDLED_ERROR           0xFFFFFFFFU

/* ---- Internal static state (64 KiB wasm32 stack safety) ---- */

typedef struct {
    uint16_t first_element[ELEM_MAX];
    uint16_t num_elements[ELEM_MAX];
    uint8_t initialized;
} EXA_ADDRESS_MAP;

static EXA_ADDRESS_MAP g_addr_map;
static uint8_t g_scratch_buf[256];

/* ---- Static helpers (no libc memcpy/memset) ---- */

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFU);
    p[1] = (uint8_t)(v & 0xFFU);
}

static void write_be24(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 16) & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)(v & 0xFFU);
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static uint32_t match_prefix(const uint8_t *buf, uint32_t buf_len,
                             const char *pat, uint32_t pat_len) {
    uint32_t i;
    if (buf_len < pat_len) {
        return 0;
    }
    for (i = 0; i < pat_len; i++) {
        if (buf[i] != (uint8_t)pat[i]) {
            return 0;
        }
    }
    return 1;
}

static uint32_t has_ieport_model(uint32_t drive_id) {
    return (drive_id == EXABYTE_440 || drive_id == EXABYTE_480) ? 1U : 0U;
}

/* ---- Scratch buffer export for JS callers ---- */

WASM_EXPORT uint32_t exa_get_scratch_buf(void) {
    return (uint32_t)(uintptr_t)g_scratch_buf;
}

WASM_EXPORT uint32_t exa_get_scratch_size(void) {
    return (uint32_t)sizeof(g_scratch_buf);
}

/* ---- 1. Model identification & feature lookup (exabyte.c:218-231, 650-804) ---- */

WASM_EXPORT uint32_t exa_identify_model(const uint8_t *product_id, uint32_t len) {
    if (!product_id || len < 7U) {
        return EXABYTE_UNKNOWN;
    }
    /* Match order from ChangerInitialize() in exabyte.c:218-228. */
    if (match_prefix(product_id, len, "EXB-440", 7U)) {
        return EXABYTE_440;
    }
    if (match_prefix(product_id, len, "EXB-480", 7U)) {
        return EXABYTE_480;
    }
    if (match_prefix(product_id, len, "EXB-210", 7U)) {
        return EXABYTE_210;
    }
    if (match_prefix(product_id, len, "EXB-220", 7U)) {
        return EXABYTE_220;
    }
    if (match_prefix(product_id, len, "EXB-10e", 7U)) {
        return EXABYTE_10;
    }
    /* EXB-10h appears in exabyte.inf:58; treat 10h/10i as EXABYTE_10 family. */
    if (match_prefix(product_id, len, "EXB-10h", 7U)) {
        return EXABYTE_10;
    }
    if (match_prefix(product_id, len, "EXB-10i", 7U)) {
        return EXABYTE_10;
    }
    if (match_prefix(product_id, len, "EXB-120", 7U)) {
        return EXABYTE_120;
    }
    return EXABYTE_UNKNOWN;
}

WASM_EXPORT uint32_t exa_has_barcode_scanner(uint8_t vendor_specific_19) {
    /* exabyte.c:740: VendorSpecific[19] & 0x01 indicates bar-code scanner. */
    return (vendor_specific_19 & 0x01U) ? 1U : 0U;
}

WASM_EXPORT uint32_t exa_has_ieport(uint32_t drive_id) {
    return has_ieport_model(drive_id);
}

WASM_EXPORT uint32_t exa_has_door_lock(uint32_t drive_id) {
    /* EXABYTE_10 clears CHANGER_LOCK_UNLOCK in exabyte.c:790. */
    if (drive_id == EXABYTE_UNKNOWN || drive_id == EXABYTE_10) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t exa_supports_serial_page80(uint32_t drive_id) {
    /* exabyte.c:231 skips EVPD page 0x80 on EXABYTE_10. */
    if (drive_id == EXABYTE_UNKNOWN || drive_id == EXABYTE_10) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t exa_get_cleaner_slots(uint32_t drive_id) {
    /* exabyte.c:655 sets NumberCleanerSlots = 1; EXABYTE_10 resets to 0 (line 794). */
    if (drive_id == EXABYTE_UNKNOWN || drive_id == EXABYTE_10) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t exa_get_magazine_size(uint32_t drive_id) {
    if (drive_id == EXABYTE_UNKNOWN) {
        return 0U;
    }
    return EXA_MAGAZINE_SIZE;
}

WASM_EXPORT uint32_t exa_get_nominal_capacity(uint32_t drive_id) {
    /* Nominal cartridge slot capacities for Exabyte library models. */
    switch (drive_id) {
        case EXABYTE_10:  return 10U;
        case EXABYTE_210: return 10U;
        case EXABYTE_220: return 20U;
        case EXABYTE_440: return 40U;
        case EXABYTE_480: return 80U;
        case EXABYTE_120: return 116U;
        default:          return 0U;
    }
}

WASM_EXPORT uint32_t exa_get_lock_unlock_caps(uint32_t drive_id) {
    /* exabyte.c:743-793 */
    if (drive_id == EXABYTE_UNKNOWN || drive_id == EXABYTE_10) {
        return 0U;
    }
    if (has_ieport_model(drive_id)) {
        return LOCK_UNLOCK_DOOR | LOCK_UNLOCK_KEYPAD | LOCK_UNLOCK_IEPORT;
    }
    return LOCK_UNLOCK_DOOR | LOCK_UNLOCK_KEYPAD;
}

WASM_EXPORT uint32_t exa_get_position_caps(uint32_t drive_id) {
    /* exabyte.c:745-781 */
    if (drive_id == EXABYTE_UNKNOWN) {
        return 0U;
    }
    if (has_ieport_model(drive_id)) {
        return CHANGER_TO_SLOT | CHANGER_TO_DRIVE | CHANGER_TO_IEPORT;
    }
    return CHANGER_TO_SLOT | CHANGER_TO_DRIVE;
}

WASM_EXPORT uint32_t exa_get_features0(uint32_t drive_id,
                                       uint8_t vendor_specific_19,
                                       uint8_t flip) {
    uint32_t features;

    if (drive_id == EXABYTE_UNKNOWN) {
        return 0U;
    }

    features = flip ? CHANGER_MEDIUM_FLIP : 0U;
    if (vendor_specific_19 & 0x01U) {
        features |= CHANGER_BAR_CODE_SCANNER_INSTALLED;
    }

    /* Base flags from ChangerGetParameters() in exabyte.c:753-765. */
    features |= CHANGER_STATUS_NON_VOLATILE
              | CHANGER_INIT_ELEM_STAT_WITH_RANGE
              | CHANGER_CLEANER_SLOT
              | CHANGER_LOCK_UNLOCK
              | CHANGER_CARTRIDGE_MAGAZINE
              | CHANGER_POSITION_TO_ELEMENT
              | CHANGER_DEVICE_REINITIALIZE_CAPABLE
              | CHANGER_PREDISMOUNT_EJECT_REQUIRED
              | CHANGER_DRIVE_CLEANING_REQUIRED
              | CHANGER_VOLUME_IDENTIFICATION
              | CHANGER_VOLUME_SEARCH
              | CHANGER_SERIAL_NUMBER_VALID
              | CHANGER_KEYPAD_ENABLE_DISABLE;

    if (has_ieport_model(drive_id)) {
        features |= CHANGER_CLOSE_IEPORT | CHANGER_OPEN_IEPORT;
    } else if (drive_id == EXABYTE_10) {
        features &= ~(CHANGER_SERIAL_NUMBER_VALID
                    | CHANGER_STATUS_NON_VOLATILE
                    | CHANGER_INIT_ELEM_STAT_WITH_RANGE
                    | CHANGER_CLEANER_SLOT
                    | CHANGER_VOLUME_IDENTIFICATION
                    | CHANGER_VOLUME_SEARCH
                    | CHANGER_LOCK_UNLOCK
                    | CHANGER_KEYPAD_ENABLE_DISABLE);
    }

    /* exabyte.c:797-804: no scanner disables volume identification & search. */
    if (!(features & CHANGER_BAR_CODE_SCANNER_INSTALLED)) {
        features &= ~(CHANGER_VOLUME_IDENTIFICATION | CHANGER_VOLUME_SEARCH);
    }

    return features;
}

WASM_EXPORT uint32_t exa_map_exception_code(uint32_t drive_id, uint8_t asq) {
    /* exabyte.c:1674-1680: EXABYTE_10 remaps exceptions to ERROR_INIT_STATUS_NEEDED. */
    if (drive_id == EXABYTE_10) {
        return ERROR_INIT_STATUS_NEEDED;
    }
    /* MapExceptionCodes() in exabyte.c:2810-2852. */
    switch (asq) {
        case 0x00U: return ERROR_LABEL_QUESTIONABLE;
        case 0x01U: return ERROR_LABEL_UNREADABLE;
        case 0x02U: return ERROR_SLOT_NOT_PRESENT;
        case 0x03U: return ERROR_LABEL_QUESTIONABLE;
        case 0x04U: return ERROR_DRIVE_NOT_INSTALLED;
        case 0x08U:
        case 0x09U:
        case 0x0AU: return ERROR_LABEL_UNREADABLE;
        default:    return ERROR_UNHANDLED_ERROR;
    }
}

/* ---- 2. 36-byte Volume Tag normalizer & validator (MAX_VOLUME_ID_SIZE) ---- */

WASM_EXPORT uint32_t exa_vtag_is_printable(uint8_t ch) {
    return (ch >= 0x20U && ch <= 0x7EU) ? 1U : 0U;
}

WASM_EXPORT uint32_t exa_vtag_is_valid(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t n;
    if (!buf) {
        return 0U;
    }
    n = (len < MAX_VOLUME_ID_SIZE) ? len : MAX_VOLUME_ID_SIZE;
    for (i = 0; i < n; i++) {
        if (!exa_vtag_is_printable(buf[i])) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t exa_vtag_is_blank(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t n;
    if (!buf) {
        return 1U;
    }
    n = (len < MAX_VOLUME_ID_SIZE) ? len : MAX_VOLUME_ID_SIZE;
    for (i = 0; i < n; i++) {
        if (buf[i] != 0x20U && buf[i] != 0x00U) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t exa_vtag_trimmed_len(const uint8_t *buf, uint32_t len) {
    uint32_t n;
    if (!buf) {
        return 0U;
    }
    n = (len < MAX_VOLUME_ID_SIZE) ? len : MAX_VOLUME_ID_SIZE;
    while (n > 0U && (buf[n - 1U] == 0x20U || buf[n - 1U] == 0x00U)) {
        n--;
    }
    return n;
}

/*
 * Normalizes a barcode string into a 36-byte right-space-padded buffer.
 * Stops reading src at src_len or first NUL byte.
 * Returns 1 if all copied bytes are printable ASCII (0x20..0x7E), 0 otherwise.
 */
WASM_EXPORT uint32_t exa_vtag_normalize(const uint8_t *src, uint32_t src_len,
                                        uint8_t *dst36) {
    uint32_t i;
    uint32_t valid = 1U;
    if (!dst36) {
        return 0U;
    }
    for (i = 0; i < MAX_VOLUME_ID_SIZE; i++) {
        dst36[i] = 0x20U;
    }
    if (!src) {
        return 1U;
    }
    for (i = 0; i < src_len && i < MAX_VOLUME_ID_SIZE; i++) {
        uint8_t ch = src[i];
        if (ch == 0x00U) {
            break;
        }
        if (exa_vtag_is_printable(ch)) {
            dst36[i] = ch;
        } else {
            valid = 0U;
        }
    }
    return valid;
}

/*
 * Builds a 40-byte SEND VOLUME TAG template buffer (MAX_VOLUME_TEMPLATE_SIZE):
 * 36-byte space-padded primary volume ID followed by 4 zero sequence bytes.
 */
WASM_EXPORT uint32_t exa_vtag_build_template(const uint8_t *src, uint32_t src_len,
                                             uint8_t *dst40) {
    uint32_t ok;
    if (!dst40) {
        return 0U;
    }
    ok = exa_vtag_normalize(src, src_len, dst40);
    dst40[36] = 0U;
    dst40[37] = 0U;
    dst40[38] = 0U;
    dst40[39] = 0U;
    return ok;
}

/* ---- 3. Mode Page 0x1D parser/encoder & address map (exabyte.c:2678-2776) ---- */

WASM_EXPORT void exa_map_reset(void) {
    uint32_t i;
    for (i = 0; i < ELEM_MAX; i++) {
        g_addr_map.first_element[i] = (uint16_t)EXA_NO_ELEMENT;
        g_addr_map.num_elements[i] = 0U;
    }
    g_addr_map.initialized = 0U;
}

/*
 * Parses SCSI Element Address Assignment Mode Page (0x1D) into g_addr_map.
 * Expects buf to point to the start of the mode page (byte 0 = page code 0x1D,
 * byte 1 = page length >= 0x10, total len >= 18 bytes).
 * Returns 1 on success, 0 on invalid page/length.
 */
WASM_EXPORT uint32_t exa_mode_page_1d_parse(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (!buf || len < 18U) {
        return 0U;
    }
    if ((buf[0] & 0x3FU) != MODE_PAGE_ELEMENT_ADDRESS) {
        return 0U;
    }
    if (buf[1] < 0x10U) {
        return 0U;
    }

    exa_map_reset();

    g_addr_map.first_element[ELEM_TRANSPORT] = (uint16_t)read_be16(buf + 2);
    g_addr_map.num_elements[ELEM_TRANSPORT]  = (uint16_t)read_be16(buf + 4);
    g_addr_map.first_element[ELEM_SLOT]      = (uint16_t)read_be16(buf + 6);
    g_addr_map.num_elements[ELEM_SLOT]       = (uint16_t)read_be16(buf + 8);
    g_addr_map.first_element[ELEM_IEPORT]    = (uint16_t)read_be16(buf + 10);
    g_addr_map.num_elements[ELEM_IEPORT]     = (uint16_t)read_be16(buf + 12);
    g_addr_map.first_element[ELEM_DRIVE]     = (uint16_t)read_be16(buf + 14);
    g_addr_map.num_elements[ELEM_DRIVE]      = (uint16_t)read_be16(buf + 16);

    g_addr_map.first_element[ELEM_DOOR]   = 0U;
    g_addr_map.num_elements[ELEM_DOOR]    = 1U;
    g_addr_map.first_element[ELEM_KEYPAD] = 0U;
    g_addr_map.num_elements[ELEM_KEYPAD]  = 1U;

    /* Determine lowest element address for AllElements (exabyte.c:2760-2767). */
    for (i = 1U; i <= ELEM_DRIVE; i++) {
        if (g_addr_map.num_elements[i] > 0U &&
            g_addr_map.first_element[i] < g_addr_map.first_element[ELEM_ALL]) {
            g_addr_map.first_element[ELEM_ALL] = g_addr_map.first_element[i];
        }
    }

    g_addr_map.initialized = 1U;
    return 1U;
}

WASM_EXPORT uint32_t exa_mode_page_1d_encode(uint32_t mt_first, uint32_t mt_count,
                                             uint32_t st_first, uint32_t st_count,
                                             uint32_t ie_first, uint32_t ie_count,
                                             uint32_t dt_first, uint32_t dt_count,
                                             uint8_t *dst20) {
    if (!dst20) {
        return 0U;
    }
    zero_bytes(dst20, MODE_PAGE_1D_TOTAL_LEN);
    dst20[0] = MODE_PAGE_ELEMENT_ADDRESS;
    dst20[1] = MODE_PAGE_1D_BODY_LEN;
    write_be16(dst20 + 2, mt_first);
    write_be16(dst20 + 4, mt_count);
    write_be16(dst20 + 6, st_first);
    write_be16(dst20 + 8, st_count);
    write_be16(dst20 + 10, ie_first);
    write_be16(dst20 + 12, ie_count);
    write_be16(dst20 + 14, dt_first);
    write_be16(dst20 + 16, dt_count);
    return MODE_PAGE_1D_TOTAL_LEN;
}

WASM_EXPORT uint32_t exa_map_is_initialized(void) {
    return (uint32_t)g_addr_map.initialized;
}

WASM_EXPORT uint32_t exa_map_first_element(uint32_t elem_type) {
    if (elem_type >= ELEM_MAX) {
        return EXA_NO_ELEMENT;
    }
    return (uint32_t)g_addr_map.first_element[elem_type];
}

WASM_EXPORT uint32_t exa_map_element_count(uint32_t elem_type) {
    if (elem_type >= ELEM_MAX) {
        return 0U;
    }
    return (uint32_t)g_addr_map.num_elements[elem_type];
}

WASM_EXPORT uint32_t exa_map_total_elements(void) {
    uint32_t i;
    uint32_t total = 0U;
    for (i = 1U; i <= ELEM_DRIVE; i++) {
        total += (uint32_t)g_addr_map.num_elements[i];
    }
    return total;
}

/* Matches ElementOutOfRange() in exabyte.c:2857-2931. */
WASM_EXPORT uint32_t exa_element_out_of_range(uint32_t ordinal,
                                              uint32_t elem_type,
                                              uint8_t intrinsic_only) {
    if (elem_type >= ELEM_MAX) {
        return 1U;
    }
    if (ordinal >= (uint32_t)g_addr_map.num_elements[elem_type]) {
        return 1U;
    }
    if (g_addr_map.first_element[elem_type] == EXA_NO_ELEMENT) {
        return 1U;
    }
    if (intrinsic_only && elem_type >= ELEM_DOOR) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t exa_map_to_device_addr(uint32_t elem_type, uint32_t ordinal) {
    if (exa_element_out_of_range(ordinal, elem_type, 0U)) {
        return EXA_NO_ELEMENT;
    }
    return (uint32_t)g_addr_map.first_element[elem_type] + ordinal;
}

/* Returns (elem_type << 16) | ordinal, or 0xFFFFFFFF if not found. */
WASM_EXPORT uint32_t exa_map_from_device_addr(uint32_t dev_addr) {
    uint32_t t;
    for (t = 1U; t <= ELEM_DRIVE; t++) {
        uint32_t first = (uint32_t)g_addr_map.first_element[t];
        uint32_t count = (uint32_t)g_addr_map.num_elements[t];
        if (count > 0U && dev_addr >= first && dev_addr < first + count) {
            return (t << 16) | (dev_addr - first);
        }
    }
    return 0xFFFFFFFFU;
}

/* ---- 4. SCSI CDB builders & element status helpers ---- */

WASM_EXPORT uint32_t exa_build_cdb_mode_sense(uint8_t page_code,
                                              uint8_t dbd,
                                              uint8_t alloc_len,
                                              uint8_t *dst6) {
    if (!dst6) {
        return 0U;
    }
    zero_bytes(dst6, 6U);
    dst6[0] = SCSIOP_MODE_SENSE;
    dst6[1] = dbd ? 0x08U : 0x00U;
    dst6[2] = page_code & 0x3FU;
    dst6[4] = alloc_len;
    return 6U;
}

WASM_EXPORT uint32_t exa_build_cdb_read_element_status(uint8_t elem_type,
                                                       uint32_t start_addr,
                                                       uint32_t num_elements,
                                                       uint8_t vol_tag,
                                                       uint32_t alloc_len,
                                                       uint8_t *dst12) {
    if (!dst12) {
        return 0U;
    }
    zero_bytes(dst12, 12U);
    dst12[0] = SCSIOP_READ_ELEMENT_STATUS;
    dst12[1] = (uint8_t)((vol_tag ? 0x10U : 0x00U) | (elem_type & 0x0FU));
    write_be16(dst12 + 2, start_addr);
    write_be16(dst12 + 4, num_elements);
    write_be24(dst12 + 7, alloc_len);
    return 12U;
}

/* SCSIOP_REQUEST_VOL_ELEMENT (0xB5), exabyte.c:2447-2465. */
WASM_EXPORT uint32_t exa_build_cdb_request_vol_element(uint8_t elem_type,
                                                       uint32_t start_addr,
                                                       uint32_t num_elements,
                                                       uint8_t vol_tag,
                                                       uint32_t alloc_len,
                                                       uint8_t *dst12) {
    if (!dst12) {
        return 0U;
    }
    zero_bytes(dst12, 12U);
    dst12[0] = SCSIOP_REQUEST_VOL_ELEMENT;
    dst12[1] = (uint8_t)((vol_tag ? 0x10U : 0x00U) | (elem_type & 0x0FU));
    write_be16(dst12 + 2, start_addr);
    write_be16(dst12 + 4, num_elements);
    write_be24(dst12 + 7, alloc_len);
    return 12U;
}

/* SCSIOP_SEND_VOLUME_TAG (0xB6), exabyte.c:2389-2403. */
WASM_EXPORT uint32_t exa_build_cdb_send_volume_tag(uint8_t elem_type,
                                                   uint32_t start_addr,
                                                   uint8_t action_code,
                                                   uint32_t param_len,
                                                   uint8_t *dst12) {
    if (!dst12) {
        return 0U;
    }
    zero_bytes(dst12, 12U);
    dst12[0] = SCSIOP_SEND_VOLUME_TAG;
    dst12[1] = elem_type & 0x0FU;
    write_be16(dst12 + 2, start_addr);
    dst12[5] = action_code & 0x1FU;
    write_be16(dst12 + 8, param_len);
    return 12U;
}

WASM_EXPORT uint32_t exa_is_valid_vol_tag_action(uint8_t action_code) {
    /* exabyte.c:2348 only accepts SEARCH_PRI_NO_SEQ (0x05). */
    return (action_code == SEARCH_PRI_NO_SEQ) ? 1U : 0U;
}

/* SCSIOP_MOVE_MEDIUM (0xA5); control=0x40 extends IEPort, 0x80 retracts it. */
WASM_EXPORT uint32_t exa_build_cdb_move_medium(uint32_t transport,
                                               uint32_t source,
                                               uint32_t dest,
                                               uint8_t flip,
                                               uint8_t control,
                                               uint8_t *dst12) {
    if (!dst12) {
        return 0U;
    }
    zero_bytes(dst12, 12U);
    dst12[0] = SCSIOP_MOVE_MEDIUM;
    write_be16(dst12 + 2, transport);
    write_be16(dst12 + 4, source);
    write_be16(dst12 + 6, dest);
    dst12[10] = flip ? 0x01U : 0x00U;
    dst12[11] = control;
    return 12U;
}

/* SCSIOP_POSITION_TO_ELEMENT (0x2B), exabyte.c:2099-2114. */
WASM_EXPORT uint32_t exa_build_cdb_position_to_element(uint32_t transport,
                                                       uint32_t dest,
                                                       uint8_t flip,
                                                       uint8_t *dst10) {
    if (!dst10) {
        return 0U;
    }
    zero_bytes(dst10, 10U);
    dst10[0] = SCSIOP_POSITION_TO_ELEMENT;
    write_be16(dst10 + 2, transport);
    write_be16(dst10 + 4, dest);
    dst10[8] = flip ? 0x01U : 0x00U;
    return 10U;
}

/* SCSIOP_INIT_ELEMENT_RANGE (0xE7), exabyte.c:1951-1969. */
WASM_EXPORT uint32_t exa_build_cdb_init_element_range(uint32_t first_addr,
                                                      uint32_t num_elements,
                                                      uint8_t bar_code_scan,
                                                      uint8_t *dst10) {
    if (!dst10) {
        return 0U;
    }
    zero_bytes(dst10, 10U);
    dst10[0] = SCSIOP_INIT_ELEMENT_RANGE;
    dst10[1] = 0x01U; /* Range bit */
    write_be16(dst10 + 2, first_addr);
    write_be16(dst10 + 6, num_elements);
    dst10[9] = bar_code_scan ? 0x00U : 0x80U; /* NoBarCode bit */
    return 10U;
}

WASM_EXPORT uint32_t exa_parse_element_status_header(const uint8_t *buf, uint32_t len) {
    if (!buf || len < 4U) {
        return 0U;
    }
    return read_be16(buf + 2);
}

/* Converts EXA_ELEMENT_DESCRIPTOR bitfields to CHANGER_ELEMENT_STATUS.Flags (exabyte.c:1661-1671). */
WASM_EXPORT uint32_t exa_parse_element_status_flags(const uint8_t *desc, uint32_t len) {
    uint32_t flags = 0U;
    if (!desc || len < 12U) {
        return 0U;
    }
    /* Byte 2: Full(0), Reserved(1), Exception(2), Accessible(3). */
    if (desc[2] & 0x01U) flags |= ELEMENT_STATUS_FULL;
    if (desc[2] & 0x04U) flags |= ELEMENT_STATUS_EXCEPT;
    if (desc[2] & 0x08U) flags |= ELEMENT_STATUS_ACCESS;
    /* Byte 6: LunValid(4), IdValid(5), NotThisBus(7). */
    if (desc[6] & 0x10U) flags |= ELEMENT_STATUS_LUN_VALID;
    if (desc[6] & 0x20U) flags |= ELEMENT_STATUS_ID_VALID;
    if (desc[6] & 0x80U) flags |= ELEMENT_STATUS_NOT_BUS;
    /* Byte 9: Invert(6), SValid(7). */
    if (desc[9] & 0x40U) flags |= ELEMENT_STATUS_INVERT;
    if (desc[9] & 0x80U) flags |= ELEMENT_STATUS_SVALID;
    return flags;
}

/* ---- 5. Changer source/dest move & exchange permission matrix ---- */

static uint32_t elem_to_dest_bit(uint32_t elem_type) {
    switch (elem_type) {
        case ELEM_TRANSPORT: return CHANGER_TO_TRANSPORT;
        case ELEM_SLOT:      return CHANGER_TO_SLOT;
        case ELEM_IEPORT:    return CHANGER_TO_IEPORT;
        case ELEM_DRIVE:     return CHANGER_TO_DRIVE;
        default:             return 0U;
    }
}

WASM_EXPORT uint32_t exa_move_from_mask(uint32_t drive_id, uint32_t src_type) {
    uint32_t mask;
    if (drive_id == EXABYTE_UNKNOWN) {
        return 0U;
    }
    if (src_type < ELEM_TRANSPORT || src_type > ELEM_DRIVE) {
        return 0U;
    }
    if (src_type == ELEM_IEPORT && !has_ieport_model(drive_id)) {
        return 0U;
    }
    /* Slot, Drive, Transport (and IEPort on 440/480) support moves. */
    mask = CHANGER_TO_SLOT | CHANGER_TO_DRIVE;
    if (has_ieport_model(drive_id)) {
        mask |= CHANGER_TO_IEPORT;
    }
    /* Transport-to-transport moves are not valid. */
    if (src_type != ELEM_TRANSPORT) {
        mask |= CHANGER_TO_TRANSPORT;
    }
    return mask;
}

WASM_EXPORT uint32_t exa_can_move(uint32_t drive_id,
                                  uint32_t src_type,
                                  uint32_t dst_type) {
    uint32_t dest_bit = elem_to_dest_bit(dst_type);
    if (!dest_bit) {
        return 0U;
    }
    return (exa_move_from_mask(drive_id, src_type) & dest_bit) ? 1U : 0U;
}

WASM_EXPORT uint32_t exa_can_move_with_caps(uint32_t src_type,
                                            uint32_t dst_type,
                                            uint32_t move_from_mask) {
    uint32_t dest_bit = elem_to_dest_bit(dst_type);
    if (src_type < ELEM_TRANSPORT || src_type > ELEM_DRIVE || !dest_bit) {
        return 0U;
    }
    return (move_from_mask & dest_bit) ? 1U : 0U;
}

WASM_EXPORT uint32_t exa_can_exchange(uint32_t drive_id,
                                      uint32_t src_type,
                                      uint32_t dst_type) {
    /* exabyte.c:2148: none of the Exabyte units support Exchange Medium. */
    (void)drive_id;
    (void)src_type;
    (void)dst_type;
    return 0U;
}
