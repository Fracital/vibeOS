/*
 * NT 5.1 (Windows XP SP1) HID Parser Driver (hidparse.sys /
 * drivers/wdm/input/hidparse) preparsed data, HIDP_CAPS, report descriptor
 * tokenizer/validator, bitfield extract/insert, button bit-array extractor,
 * and HIDP_STATUS_* classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/input/hidparse/hidparse.h:
 *       HIDP_PREPARSED_DATA_SIGNATURE1 ('PdiH' = 0x50646948),
 *       HIDP_PREPARSED_DATA_SIGNATURE2 ('RDK ' = 0x52444B20),
 *       HIDP_ISCONST, HIDP_ISARRAY, HIDP_ISABSOLUTE, HIDP_HASNULL,
 *       HIDP_CHANNEL_DESC, _CHANNEL_REPORT_HEADER, HIDP_PREPARSED_DATA,
 *       HIDP_PRIVATE_LINK_COLLECTION_NODE.
 *   - drivers/wdm/input/inc/hidtoken.h:
 *       HIDP_ITEM_LONG (0xFE), HIDP_ITEM_LENGTH_DATA (0x03),
 *       HIDP_IS_MAIN_ITEM, HIDP_IS_GLOBAL_ITEM, HIDP_IS_LOCAL_ITEM,
 *       HIDP_MAIN_* (Input/Output/Feature/Collection/EndCollection),
 *       HIDP_GLOBAL_* (UsagePage/LogMin/LogMax/PhyMin/PhyMax/UnitExp/
 *         Unit/ReportSize/ReportID/ReportCount/Push/Pop),
 *       HIDP_LOCAL_* (Usage/UsageMin/UsageMax/Desig/String/Delimiter).
 *   - drivers/wdm/input/hidparse/descript.c:
 *       Short/long item length decoding, collection nesting checks,
 *       HIDP_ITEM_LONG handling (NT5.1 rejects long items in strict mode),
 *       Global PUSH/POP state stack semantics.
 *   - drivers/wdm/input/hidparse/query.c:
 *       HidP_ExtractData(), HidP_InsertData(), HidP_GetCaps()
 *       (note: NT5.1 query.c line 291 has a typo writing index [0] while
 *       zeroing Capabilities; this port zeroes all 64 bytes properly),
 *       HidP_GetUsages() 1-bit button extraction, HidP_GetUsageValue()
 *       and HidP_GetScaledUsageValue() sign extension.
 *   - public/ddk/inc/wdm/hidpi.h:
 *       HIDP_REPORT_TYPE (HidP_Input=0, HidP_Output=1, HidP_Feature=2),
 *       HIDP_CAPS (64 bytes under pshpack4), FACILITY_HID_ERROR_CODE (0x11),
 *       HIDP_ERROR_CODES(SEV, CODE), HIDP_STATUS_* status codes.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (hidpi.h, hidparse.h, hidtoken.h) ---- */

#define HIDP_PREPARSED_DATA_SIGNATURE1  0x50646948U /* 'PdiH' */
#define HIDP_PREPARSED_DATA_SIGNATURE2  0x52444B20U /* 'RDK ' */

#define HIDP_CAPS_BYTE_SIZE             64U
#define HIDP_PPD_HEADER_SIZE            40U

/* HIDP_REPORT_TYPE (hidpi.h) */
#define HIDP_REPORT_INPUT               0U
#define HIDP_REPORT_OUTPUT              1U
#define HIDP_REPORT_FEATURE             2U

/* Main item flag macros (hidparse.h) */
#define HIDP_FLAG_CONST                 0x01U
#define HIDP_FLAG_VARIABLE              0x02U
#define HIDP_FLAG_RELATIVE              0x04U
#define HIDP_FLAG_HAS_NULL              0x40U

/* Item encoding (hidtoken.h) */
#define HIDP_ITEM_LONG                  0xFEU
#define HIDP_ITEM_LENGTH_MASK           0x03U
#define HIDP_ITEM_TYPE_MASK             0x0CU
#define HIDP_ITEM_TAG_MASK              0xF0U

#define HIDP_ITEM_TYPE_MAIN             0x00U
#define HIDP_ITEM_TYPE_GLOBAL           0x04U
#define HIDP_ITEM_TYPE_LOCAL            0x08U
#define HIDP_ITEM_TYPE_RESERVED         0x0CU

/* Main item tags (high nibble) */
#define HIDP_TAG_INPUT                  0x80U
#define HIDP_TAG_OUTPUT                 0x90U
#define HIDP_TAG_COLLECTION             0xA0U
#define HIDP_TAG_FEATURE                0xB0U
#define HIDP_TAG_ENDCOLLECTION          0xC0U

/* Global item tags (high nibble) */
#define HIDP_TAG_USAGE_PAGE             0x00U
#define HIDP_TAG_LOG_MIN                0x10U
#define HIDP_TAG_LOG_MAX                0x20U
#define HIDP_TAG_PHY_MIN                0x30U
#define HIDP_TAG_PHY_MAX                0x40U
#define HIDP_TAG_UNIT_EXP               0x50U
#define HIDP_TAG_UNIT                   0x60U
#define HIDP_TAG_REPORT_SIZE            0x70U
#define HIDP_TAG_REPORT_ID              0x80U
#define HIDP_TAG_REPORT_COUNT           0x90U
#define HIDP_TAG_PUSH                   0xA0U
#define HIDP_TAG_POP                    0xB0U

/* Local item tags (high nibble) */
#define HIDP_TAG_USAGE                  0x00U
#define HIDP_TAG_USAGE_MIN              0x10U
#define HIDP_TAG_USAGE_MAX              0x20U
#define HIDP_TAG_DESIG_INDEX            0x30U
#define HIDP_TAG_DESIG_MIN              0x40U
#define HIDP_TAG_DESIG_MAX              0x50U
#define HIDP_TAG_STRING_INDEX           0x70U
#define HIDP_TAG_STRING_MIN             0x80U
#define HIDP_TAG_STRING_MAX             0x90U
#define HIDP_TAG_DELIMITER              0xA0U

/* FACILITY_HID_ERROR_CODE and HIDP_ERROR_CODES (hidpi.h) */
#define FACILITY_HID_ERROR_CODE         0x11U
#define HIDP_ERROR_CODES(sev, code)     \
    ((((uint32_t)(sev)) << 28) | (FACILITY_HID_ERROR_CODE << 16) | ((uint32_t)(code)))

#define HIDP_STATUS_SUCCESS                 HIDP_ERROR_CODES(0x0U, 0x00U)
#define HIDP_STATUS_NULL                    HIDP_ERROR_CODES(0x8U, 0x01U)
#define HIDP_STATUS_INVALID_PREPARSED_DATA  HIDP_ERROR_CODES(0xCU, 0x01U)
#define HIDP_STATUS_INVALID_REPORT_TYPE     HIDP_ERROR_CODES(0xCU, 0x02U)
#define HIDP_STATUS_INVALID_REPORT_LENGTH   HIDP_ERROR_CODES(0xCU, 0x03U)
#define HIDP_STATUS_USAGE_NOT_FOUND         HIDP_ERROR_CODES(0xCU, 0x04U)
#define HIDP_STATUS_VALUE_OUT_OF_RANGE      HIDP_ERROR_CODES(0xCU, 0x05U)
#define HIDP_STATUS_BAD_LOG_PHY_VALUES      HIDP_ERROR_CODES(0xCU, 0x06U)
#define HIDP_STATUS_BUFFER_TOO_SMALL        HIDP_ERROR_CODES(0xCU, 0x07U)
#define HIDP_STATUS_INTERNAL_ERROR          HIDP_ERROR_CODES(0xCU, 0x08U)
#define HIDP_STATUS_I8042_TRANS_UNKNOWN     HIDP_ERROR_CODES(0xCU, 0x09U)
#define HIDP_STATUS_INCOMPATIBLE_REPORT_ID  HIDP_ERROR_CODES(0xCU, 0x0AU)
#define HIDP_STATUS_NOT_VALUE_ARRAY         HIDP_ERROR_CODES(0xCU, 0x0BU)
#define HIDP_STATUS_IS_VALUE_ARRAY          HIDP_ERROR_CODES(0xCU, 0x0CU)
#define HIDP_STATUS_DATA_INDEX_NOT_FOUND    HIDP_ERROR_CODES(0xCU, 0x0DU)
#define HIDP_STATUS_DATA_INDEX_OUT_OF_RANGE HIDP_ERROR_CODES(0xCU, 0x0EU)
#define HIDP_STATUS_BUTTON_NOT_PRESSED      HIDP_ERROR_CODES(0xCU, 0x0FU)
#define HIDP_STATUS_REPORT_DOES_NOT_EXIST   HIDP_ERROR_CODES(0xCU, 0x10U)
#define HIDP_STATUS_NOT_IMPLEMENTED         HIDP_ERROR_CODES(0xCU, 0x20U)

/* Status class IDs returned by hidp_status_class() */
#define HIDP_CLS_UNKNOWN                0U
#define HIDP_CLS_SUCCESS                1U
#define HIDP_CLS_NULL                   2U
#define HIDP_CLS_INVALID_PPD            3U
#define HIDP_CLS_INVALID_REPORT_TYPE    4U
#define HIDP_CLS_INVALID_REPORT_LENGTH  5U
#define HIDP_CLS_USAGE_NOT_FOUND        6U
#define HIDP_CLS_VALUE_OUT_OF_RANGE     7U
#define HIDP_CLS_BAD_LOG_PHY_VALUES     8U
#define HIDP_CLS_BUFFER_TOO_SMALL       9U
#define HIDP_CLS_INTERNAL_ERROR         10U
#define HIDP_CLS_I8042_TRANS_UNKNOWN    11U
#define HIDP_CLS_INCOMPATIBLE_REPORT_ID 12U
#define HIDP_CLS_NOT_VALUE_ARRAY        13U
#define HIDP_CLS_IS_VALUE_ARRAY         14U
#define HIDP_CLS_DATA_INDEX_NOT_FOUND   15U
#define HIDP_CLS_DATA_INDEX_OOR         16U
#define HIDP_CLS_BUTTON_NOT_PRESSED     17U
#define HIDP_CLS_REPORT_DOES_NOT_EXIST  18U
#define HIDP_CLS_NOT_IMPLEMENTED        19U

/* Descriptor validator error bitmask */
#define HIDP_DESC_OK                    0x00U
#define HIDP_DESC_ERR_TRUNCATED         0x01U
#define HIDP_DESC_ERR_LONG_ITEM         0x02U
#define HIDP_DESC_ERR_STACK_OVERFLOW    0x04U
#define HIDP_DESC_ERR_STACK_UNDERFLOW   0x08U
#define HIDP_DESC_ERR_UNBALANCED_COLL   0x10U
#define HIDP_DESC_ERR_COLL_DEPTH        0x20U
#define HIDP_DESC_ERR_BAD_REPORT_SIZE   0x40U
#define HIDP_DESC_ERR_EMPTY             0x80U

/* Static limits */
#define HIDP_MAX_GLOBAL_STACK           8U
#define HIDP_MAX_COLL_DEPTH             16U
#define HIDP_MAX_REPORT_IDS             16U
#define HIDP_MAX_WORK_BUF               4096U
#define HIDP_MAX_OUT_BUF                1024U
#define HIDP_MAX_DESC_BUF               2048U

/* ---- Static freestanding buffers (avoid 64 KiB wasm32 stack limit) ---- */

static uint8_t g_work_buf[HIDP_MAX_WORK_BUF];
static uint8_t g_out_buf[HIDP_MAX_OUT_BUF];
static uint8_t g_desc_buf[HIDP_MAX_DESC_BUF];

/* Global item state saved across PUSH/POP */
typedef struct {
    uint32_t usage_page;
    int32_t  logical_min;
    int32_t  logical_max;
    int32_t  physical_min;
    int32_t  physical_max;
    int32_t  unit_exp;
    uint32_t unit;
    uint32_t report_size;
    uint32_t report_count;
    uint32_t report_id;
} HidGlobalState;

static HidGlobalState g_global_stack[HIDP_MAX_GLOBAL_STACK];

typedef struct {
    uint32_t total_items;
    uint32_t short_items;
    uint32_t long_items;
    uint32_t max_coll_depth;
    uint32_t coll_nodes;
    uint32_t final_coll_depth;
    uint32_t final_stack_depth;
    uint32_t errors;
    uint32_t has_report_ids;
    uint32_t first_error_offset;
    uint32_t last_item_offset;
    uint32_t last_item_prefix;
    uint32_t last_item_size;
    uint32_t last_item_type;
    uint32_t last_item_tag;
    uint32_t top_usage;
    uint32_t top_usage_page;
    uint32_t input_bits[HIDP_MAX_REPORT_IDS];
    uint32_t output_bits[HIDP_MAX_REPORT_IDS];
    uint32_t feature_bits[HIDP_MAX_REPORT_IDS];
    uint32_t report_id_map[HIDP_MAX_REPORT_IDS];
    uint32_t report_id_count;
    uint32_t in_button_caps;
    uint32_t in_value_caps;
    uint32_t in_data_indices;
    uint32_t out_button_caps;
    uint32_t out_value_caps;
    uint32_t out_data_indices;
    uint32_t feat_button_caps;
    uint32_t feat_value_caps;
    uint32_t feat_data_indices;
} HidDescStats;

static HidDescStats g_desc_stats;

/* ---- Internal byte helpers (no libc memcpy/memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static void copy_global_state(HidGlobalState *dst, const HidGlobalState *src) {
    dst->usage_page   = src->usage_page;
    dst->logical_min  = src->logical_min;
    dst->logical_max  = src->logical_max;
    dst->physical_min = src->physical_min;
    dst->physical_max = src->physical_max;
    dst->unit_exp     = src->unit_exp;
    dst->unit         = src->unit;
    dst->report_size  = src->report_size;
    dst->report_count = src->report_count;
    dst->report_id    = src->report_id;
}

static int32_t sign_extend_n(uint32_t raw, uint32_t bit_count) {
    uint32_t sign_bit;
    uint32_t mask;
    if (bit_count == 0U) {
        return 0;
    }
    if (bit_count >= 32U) {
        return (int32_t)raw;
    }
    mask = (1U << bit_count) - 1U;
    raw &= mask;
    sign_bit = 1U << (bit_count - 1U);
    if ((raw & sign_bit) != 0U) {
        return (int32_t)(raw | (~mask));
    }
    return (int32_t)raw;
}

static uint32_t decode_item_unsigned(const uint8_t *data, uint32_t len) {
    if (len == 0U) {
        return 0U;
    }
    if (len == 1U) {
        return (uint32_t)data[0];
    }
    if (len == 2U) {
        return (uint32_t)read_u16_le(data);
    }
    return read_u32_le(data);
}

static int32_t decode_item_signed(const uint8_t *data, uint32_t len) {
    uint32_t raw = decode_item_unsigned(data, len);
    if (len == 0U) {
        return 0;
    }
    return sign_extend_n(raw, len << 3);
}

static uint32_t get_or_add_report_id_slot(uint32_t report_id) {
    uint32_t i;
    for (i = 0U; i < g_desc_stats.report_id_count; i++) {
        if (g_desc_stats.report_id_map[i] == report_id) {
            return i;
        }
    }
    if (g_desc_stats.report_id_count < HIDP_MAX_REPORT_IDS) {
        uint32_t slot = g_desc_stats.report_id_count;
        g_desc_stats.report_id_map[slot] = report_id;
        g_desc_stats.report_id_count = slot + 1U;
        return slot;
    }
    return HIDP_MAX_REPORT_IDS - 1U;
}

static uint32_t max_report_byte_len(const uint32_t *bits_arr, uint32_t count,
                                    uint32_t has_report_ids) {
    uint32_t i;
    uint32_t best = 0U;
    for (i = 0U; i < count; i++) {
        if (bits_arr[i] > 0U) {
            uint32_t bytes = (bits_arr[i] + 7U) >> 3;
            /* HID reports always include 1 report ID byte in HIDP_CAPS. */
            if (has_report_ids != 0U) {
                bytes += 1U;
            } else {
                bytes += 1U;
            }
            if (bytes > best) {
                best = bytes;
            }
        }
    }
    return best;
}

/* ---- Exported static buffer accessors ---- */

WASM_EXPORT uint32_t hidp_get_work_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT uint32_t hidp_get_work_buf_cap(void) {
    return HIDP_MAX_WORK_BUF;
}

WASM_EXPORT uint32_t hidp_get_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t hidp_get_out_buf_cap(void) {
    return HIDP_MAX_OUT_BUF;
}

WASM_EXPORT uint32_t hidp_get_desc_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_desc_buf;
}

WASM_EXPORT uint32_t hidp_get_desc_buf_cap(void) {
    return HIDP_MAX_DESC_BUF;
}

/* ---- HIDP_STATUS_* error code classifier (hidpi.h) ---- */

WASM_EXPORT uint32_t hidp_status_from_class(uint32_t cls) {
    switch (cls) {
    case HIDP_CLS_SUCCESS:                return HIDP_STATUS_SUCCESS;
    case HIDP_CLS_NULL:                   return HIDP_STATUS_NULL;
    case HIDP_CLS_INVALID_PPD:            return HIDP_STATUS_INVALID_PREPARSED_DATA;
    case HIDP_CLS_INVALID_REPORT_TYPE:    return HIDP_STATUS_INVALID_REPORT_TYPE;
    case HIDP_CLS_INVALID_REPORT_LENGTH:  return HIDP_STATUS_INVALID_REPORT_LENGTH;
    case HIDP_CLS_USAGE_NOT_FOUND:        return HIDP_STATUS_USAGE_NOT_FOUND;
    case HIDP_CLS_VALUE_OUT_OF_RANGE:     return HIDP_STATUS_VALUE_OUT_OF_RANGE;
    case HIDP_CLS_BAD_LOG_PHY_VALUES:     return HIDP_STATUS_BAD_LOG_PHY_VALUES;
    case HIDP_CLS_BUFFER_TOO_SMALL:       return HIDP_STATUS_BUFFER_TOO_SMALL;
    case HIDP_CLS_INTERNAL_ERROR:         return HIDP_STATUS_INTERNAL_ERROR;
    case HIDP_CLS_I8042_TRANS_UNKNOWN:    return HIDP_STATUS_I8042_TRANS_UNKNOWN;
    case HIDP_CLS_INCOMPATIBLE_REPORT_ID: return HIDP_STATUS_INCOMPATIBLE_REPORT_ID;
    case HIDP_CLS_NOT_VALUE_ARRAY:        return HIDP_STATUS_NOT_VALUE_ARRAY;
    case HIDP_CLS_IS_VALUE_ARRAY:         return HIDP_STATUS_IS_VALUE_ARRAY;
    case HIDP_CLS_DATA_INDEX_NOT_FOUND:   return HIDP_STATUS_DATA_INDEX_NOT_FOUND;
    case HIDP_CLS_DATA_INDEX_OOR:         return HIDP_STATUS_DATA_INDEX_OUT_OF_RANGE;
    case HIDP_CLS_BUTTON_NOT_PRESSED:     return HIDP_STATUS_BUTTON_NOT_PRESSED;
    case HIDP_CLS_REPORT_DOES_NOT_EXIST:  return HIDP_STATUS_REPORT_DOES_NOT_EXIST;
    case HIDP_CLS_NOT_IMPLEMENTED:        return HIDP_STATUS_NOT_IMPLEMENTED;
    default:                              return 0U;
    }
}

WASM_EXPORT uint32_t hidp_status_is_hid(uint32_t status) {
    return (((status >> 16) & 0x0FFFU) == FACILITY_HID_ERROR_CODE) ? 1U : 0U;
}

WASM_EXPORT uint32_t hidp_status_severity(uint32_t status) {
    return (status >> 30) & 0x03U;
}

WASM_EXPORT uint32_t hidp_status_is_success(uint32_t status) {
    return (status == HIDP_STATUS_SUCCESS) ? 1U : 0U;
}

WASM_EXPORT uint32_t hidp_status_is_error(uint32_t status) {
    return ((status & 0x80000000U) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t hidp_status_subcode(uint32_t status) {
    return status & 0xFFFFU;
}

WASM_EXPORT uint32_t hidp_status_class(uint32_t status) {
    switch (status) {
    case HIDP_STATUS_SUCCESS:                 return HIDP_CLS_SUCCESS;
    case HIDP_STATUS_NULL:                    return HIDP_CLS_NULL;
    case HIDP_STATUS_INVALID_PREPARSED_DATA:  return HIDP_CLS_INVALID_PPD;
    case HIDP_STATUS_INVALID_REPORT_TYPE:     return HIDP_CLS_INVALID_REPORT_TYPE;
    case HIDP_STATUS_INVALID_REPORT_LENGTH:   return HIDP_CLS_INVALID_REPORT_LENGTH;
    case HIDP_STATUS_USAGE_NOT_FOUND:         return HIDP_CLS_USAGE_NOT_FOUND;
    case HIDP_STATUS_VALUE_OUT_OF_RANGE:      return HIDP_CLS_VALUE_OUT_OF_RANGE;
    case HIDP_STATUS_BAD_LOG_PHY_VALUES:      return HIDP_CLS_BAD_LOG_PHY_VALUES;
    case HIDP_STATUS_BUFFER_TOO_SMALL:        return HIDP_CLS_BUFFER_TOO_SMALL;
    case HIDP_STATUS_INTERNAL_ERROR:          return HIDP_CLS_INTERNAL_ERROR;
    case HIDP_STATUS_I8042_TRANS_UNKNOWN:     return HIDP_CLS_I8042_TRANS_UNKNOWN;
    case HIDP_STATUS_INCOMPATIBLE_REPORT_ID:  return HIDP_CLS_INCOMPATIBLE_REPORT_ID;
    case HIDP_STATUS_NOT_VALUE_ARRAY:         return HIDP_CLS_NOT_VALUE_ARRAY;
    case HIDP_STATUS_IS_VALUE_ARRAY:          return HIDP_CLS_IS_VALUE_ARRAY;
    case HIDP_STATUS_DATA_INDEX_NOT_FOUND:    return HIDP_CLS_DATA_INDEX_NOT_FOUND;
    case HIDP_STATUS_DATA_INDEX_OUT_OF_RANGE: return HIDP_CLS_DATA_INDEX_OOR;
    case HIDP_STATUS_BUTTON_NOT_PRESSED:      return HIDP_CLS_BUTTON_NOT_PRESSED;
    case HIDP_STATUS_REPORT_DOES_NOT_EXIST:   return HIDP_CLS_REPORT_DOES_NOT_EXIST;
    case HIDP_STATUS_NOT_IMPLEMENTED:         return HIDP_CLS_NOT_IMPLEMENTED;
    default:                                  return HIDP_CLS_UNKNOWN;
    }
}

/* ---- Preparsed data signature and HIDP_CAPS encode/decode/validate ---- */

WASM_EXPORT uint32_t hidp_caps_size(void) {
    return HIDP_CAPS_BYTE_SIZE;
}

WASM_EXPORT uint32_t hidp_ppd_signature1(void) {
    return HIDP_PREPARSED_DATA_SIGNATURE1;
}

WASM_EXPORT uint32_t hidp_ppd_signature2(void) {
    return HIDP_PREPARSED_DATA_SIGNATURE2;
}

WASM_EXPORT uint32_t hidp_validate_ppd_header(uint32_t ppd_ptr, uint32_t ppd_len) {
    const uint8_t *ppd;
    uint32_t sig1;
    uint32_t sig2;
    if (ppd_ptr == 0U || ppd_len < HIDP_PPD_HEADER_SIZE) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    ppd = (const uint8_t *)(uintptr_t)ppd_ptr;
    sig1 = read_u32_le(ppd + 0U);
    sig2 = read_u32_le(ppd + 4U);
    if (sig1 != HIDP_PREPARSED_DATA_SIGNATURE1 ||
        sig2 != HIDP_PREPARSED_DATA_SIGNATURE2) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    return HIDP_STATUS_SUCCESS;
}

/*
 * Encodes a 64-byte HIDP_CAPS struct matching public/ddk/inc/wdm/hidpi.h.
 * Zeroes Reserved[17] explicitly.
 */
WASM_EXPORT uint32_t hidp_caps_encode(
    uint32_t out_ptr,
    uint32_t out_len,
    uint32_t usage,
    uint32_t usage_page,
    uint32_t in_byte_len,
    uint32_t out_byte_len,
    uint32_t feat_byte_len,
    uint32_t num_link_nodes,
    uint32_t in_btn_caps,
    uint32_t in_val_caps,
    uint32_t in_data_idx,
    uint32_t out_btn_caps,
    uint32_t out_val_caps,
    uint32_t out_data_idx,
    uint32_t feat_btn_caps,
    uint32_t feat_val_caps,
    uint32_t feat_data_idx
) {
    uint8_t *out;
    if (out_ptr == 0U) {
        return HIDP_STATUS_INVALID_PREPARSED_DATA;
    }
    if (out_len < HIDP_CAPS_BYTE_SIZE) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(out, HIDP_CAPS_BYTE_SIZE);
    write_u16_le(out + 0U,  (uint16_t)usage);
    write_u16_le(out + 2U,  (uint16_t)usage_page);
    write_u16_le(out + 4U,  (uint16_t)in_byte_len);
    write_u16_le(out + 6U,  (uint16_t)out_byte_len);
    write_u16_le(out + 8U,  (uint16_t)feat_byte_len);
    write_u16_le(out + 44U, (uint16_t)num_link_nodes);
    write_u16_le(out + 46U, (uint16_t)in_btn_caps);
    write_u16_le(out + 48U, (uint16_t)in_val_caps);
    write_u16_le(out + 50U, (uint16_t)in_data_idx);
    write_u16_le(out + 52U, (uint16_t)out_btn_caps);
    write_u16_le(out + 54U, (uint16_t)out_val_caps);
    write_u16_le(out + 56U, (uint16_t)out_data_idx);
    write_u16_le(out + 58U, (uint16_t)feat_btn_caps);
    write_u16_le(out + 60U, (uint16_t)feat_val_caps);
    write_u16_le(out + 62U, (uint16_t)feat_data_idx);
    return HIDP_STATUS_SUCCESS;
}

/*
 * Reads a uint16_t field by index (0..31) from an encoded 64-byte HIDP_CAPS.
 */
WASM_EXPORT uint32_t hidp_caps_get_field(uint32_t caps_ptr, uint32_t caps_len, uint32_t field_idx) {
    const uint8_t *caps;
    if (caps_ptr == 0U || caps_len < HIDP_CAPS_BYTE_SIZE || field_idx >= 32U) {
        return 0U;
    }
    caps = (const uint8_t *)(uintptr_t)caps_ptr;
    return (uint32_t)read_u16_le(caps + (field_idx << 1));
}

/*
 * Validates an encoded HIDP_CAPS buffer: checks size, reserved words zero,
 * report byte lengths vs caps counts, and data index lower bounds.
 */
WASM_EXPORT uint32_t hidp_caps_validate(uint32_t caps_ptr, uint32_t caps_len) {
    const uint8_t *caps;
    uint32_t i;
    uint32_t in_len, out_len, feat_len;
    uint32_t in_btn, in_val, in_idx;
    uint32_t out_btn, out_val, out_idx;
    uint32_t feat_btn, feat_val, feat_idx;
    if (caps_ptr == 0U || caps_len < HIDP_CAPS_BYTE_SIZE) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    caps = (const uint8_t *)(uintptr_t)caps_ptr;
    /* Reserved[17] lives at byte offsets 10..43 */
    for (i = 10U; i < 44U; i++) {
        if (caps[i] != 0U) {
            return HIDP_STATUS_INTERNAL_ERROR;
        }
    }
    in_len   = (uint32_t)read_u16_le(caps + 4U);
    out_len  = (uint32_t)read_u16_le(caps + 6U);
    feat_len = (uint32_t)read_u16_le(caps + 8U);
    in_btn   = (uint32_t)read_u16_le(caps + 46U);
    in_val   = (uint32_t)read_u16_le(caps + 48U);
    in_idx   = (uint32_t)read_u16_le(caps + 50U);
    out_btn  = (uint32_t)read_u16_le(caps + 52U);
    out_val  = (uint32_t)read_u16_le(caps + 54U);
    out_idx  = (uint32_t)read_u16_le(caps + 56U);
    feat_btn = (uint32_t)read_u16_le(caps + 58U);
    feat_val = (uint32_t)read_u16_le(caps + 60U);
    feat_idx = (uint32_t)read_u16_le(caps + 62U);

    if ((in_btn + in_val) > 0U && in_len == 0U) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    if ((out_btn + out_val) > 0U && out_len == 0U) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    if ((feat_btn + feat_val) > 0U && feat_len == 0U) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    if (in_idx < (in_btn + in_val) ||
        out_idx < (out_btn + out_val) ||
        feat_idx < (feat_btn + feat_val)) {
        return HIDP_STATUS_DATA_INDEX_OUT_OF_RANGE;
    }
    return HIDP_STATUS_SUCCESS;
}

/*
 * Simplified HidP_GetCaps() operating on a HIDP_PREPARSED_DATA header
 * (matching hidparse.h layout):
 *   0: Signature1 (4B), 4: Signature2 (4B), 8: Usage (2B), 10: UsagePage (2B),
 *   12: PowerButtonMask (4B),
 *   16: Input  _CHANNEL_REPORT_HEADER (Offset, Size, Index, ByteLen: 8B),
 *   24: Output _CHANNEL_REPORT_HEADER (8B),
 *   32: Feature _CHANNEL_REPORT_HEADER (8B),
 *   40: LinkCollectionArrayOffset (2B), 42: LinkCollectionArrayLength (2B).
 * If out_caps_len < 64, returns HIDP_STATUS_BUFFER_TOO_SMALL.
 */
WASM_EXPORT uint32_t hidp_get_caps_from_ppd(
    uint32_t ppd_ptr,
    uint32_t ppd_len,
    uint32_t out_caps_ptr,
    uint32_t out_caps_len
) {
    const uint8_t *ppd;
    uint32_t status;
    uint16_t usage, usage_page;
    uint16_t in_byte_len, out_byte_len, feat_byte_len;
    uint16_t link_nodes = 0U;

    status = hidp_validate_ppd_header(ppd_ptr, ppd_len);
    if (status != HIDP_STATUS_SUCCESS) {
        return status;
    }
    if (out_caps_ptr == 0U || out_caps_len < HIDP_CAPS_BYTE_SIZE) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    ppd = (const uint8_t *)(uintptr_t)ppd_ptr;
    usage         = read_u16_le(ppd + 8U);
    usage_page    = read_u16_le(ppd + 10U);
    in_byte_len   = read_u16_le(ppd + 16U + 6U);
    out_byte_len  = read_u16_le(ppd + 24U + 6U);
    feat_byte_len = read_u16_le(ppd + 32U + 6U);
    if (ppd_len >= 44U) {
        link_nodes = read_u16_le(ppd + 42U);
    }

    return hidp_caps_encode(
        out_caps_ptr, out_caps_len,
        usage, usage_page,
        in_byte_len, out_byte_len, feat_byte_len,
        link_nodes,
        read_u16_le(ppd + 16U + 2U), 0U, read_u16_le(ppd + 16U + 2U),
        read_u16_le(ppd + 24U + 2U), 0U, read_u16_le(ppd + 24U + 2U),
        read_u16_le(ppd + 32U + 2U), 0U, read_u16_le(ppd + 32U + 2U)
    );
}

/* ---- Report descriptor short/long item tokenizer & validator ---- */

/*
 * Walks one HID report descriptor item starting at offset.
 * Returns the next byte offset on success, or 0 on truncation/invalid offset.
 * Stores decoded fields in g_desc_stats.last_item_*.
 */
WASM_EXPORT uint32_t hidp_desc_step_item(uint32_t desc_ptr, uint32_t desc_len, uint32_t offset) {
    const uint8_t *desc;
    uint8_t prefix;
    uint32_t size;
    uint32_t total_len;

    if (desc_ptr == 0U || offset >= desc_len) {
        return 0U;
    }
    desc = (const uint8_t *)(uintptr_t)desc_ptr;
    prefix = desc[offset];

    if (prefix == HIDP_ITEM_LONG) {
        /* Long item: 0xFE, bDataSize, bLongItemTag, data[bDataSize] */
        if (offset + 3U > desc_len) {
            return 0U;
        }
        size = (uint32_t)desc[offset + 1U];
        total_len = 3U + size;
        if (offset + total_len > desc_len) {
            return 0U;
        }
        g_desc_stats.last_item_offset = offset;
        g_desc_stats.last_item_prefix = (uint32_t)prefix;
        g_desc_stats.last_item_size   = size;
        g_desc_stats.last_item_type   = HIDP_ITEM_TYPE_RESERVED;
        g_desc_stats.last_item_tag    = (uint32_t)desc[offset + 2U];
        return offset + total_len;
    }

    size = (uint32_t)(prefix & HIDP_ITEM_LENGTH_MASK);
    if (size == 3U) {
        size = 4U;
    }
    total_len = 1U + size;
    if (offset + total_len > desc_len) {
        return 0U;
    }
    g_desc_stats.last_item_offset = offset;
    g_desc_stats.last_item_prefix = (uint32_t)prefix;
    g_desc_stats.last_item_size   = size;
    g_desc_stats.last_item_type   = (uint32_t)(prefix & HIDP_ITEM_TYPE_MASK);
    g_desc_stats.last_item_tag    = (uint32_t)(prefix & HIDP_ITEM_TAG_MASK);
    return offset + total_len;
}

/*
 * Full descriptor tokenizer and validator.
 * If strict_nt51 != 0, treats HIDP_ITEM_LONG (0xFE) as HIDP_DESC_ERR_LONG_ITEM,
 * matching NT 5.1 descript.c line 720.
 * Returns HIDP_DESC_OK (0) when valid, otherwise a bitmask of HIDP_DESC_ERR_*.
 */
WASM_EXPORT uint32_t hidp_desc_validate(uint32_t desc_ptr, uint32_t desc_len, uint32_t strict_nt51) {
    const uint8_t *desc;
    uint32_t offset = 0U;
    uint32_t stack_top = 0U;
    uint32_t coll_depth = 0U;
    uint32_t local_usage = 0U;
    uint32_t local_usage_min = 0U;
    uint32_t local_usage_max = 0U;
    uint32_t local_has_usage = 0U;
    uint32_t local_has_range = 0U;
    uint32_t local_usage_count = 0U;
    uint32_t seen_top_coll = 0U;

    zero_bytes((uint8_t *)&g_desc_stats, (uint32_t)sizeof(g_desc_stats));
    zero_bytes((uint8_t *)g_global_stack, (uint32_t)sizeof(g_global_stack));

    if (desc_ptr == 0U || desc_len == 0U) {
        g_desc_stats.errors = HIDP_DESC_ERR_EMPTY;
        return HIDP_DESC_ERR_EMPTY;
    }
    desc = (const uint8_t *)(uintptr_t)desc_ptr;

    while (offset < desc_len) {
        uint8_t prefix = desc[offset];
        uint32_t next;
        const uint8_t *data;
        uint32_t size;
        uint32_t type;
        uint32_t tag;

        next = hidp_desc_step_item(desc_ptr, desc_len, offset);
        if (next == 0U) {
            if (g_desc_stats.errors == 0U) {
                g_desc_stats.first_error_offset = offset;
            }
            g_desc_stats.errors |= HIDP_DESC_ERR_TRUNCATED;
            break;
        }

        g_desc_stats.total_items++;
        size = g_desc_stats.last_item_size;
        type = g_desc_stats.last_item_type;
        tag  = g_desc_stats.last_item_tag;

        if (prefix == HIDP_ITEM_LONG) {
            g_desc_stats.long_items++;
            if (strict_nt51 != 0U) {
                if (g_desc_stats.errors == 0U) {
                    g_desc_stats.first_error_offset = offset;
                }
                g_desc_stats.errors |= HIDP_DESC_ERR_LONG_ITEM;
            }
            offset = next;
            continue;
        }

        g_desc_stats.short_items++;
        data = desc + offset + 1U;

        if (type == HIDP_ITEM_TYPE_GLOBAL) {
            HidGlobalState *gs = &g_global_stack[stack_top];
            switch (tag) {
            case HIDP_TAG_USAGE_PAGE:
                gs->usage_page = decode_item_unsigned(data, size);
                break;
            case HIDP_TAG_LOG_MIN:
                gs->logical_min = decode_item_signed(data, size);
                break;
            case HIDP_TAG_LOG_MAX:
                gs->logical_max = decode_item_signed(data, size);
                break;
            case HIDP_TAG_PHY_MIN:
                gs->physical_min = decode_item_signed(data, size);
                break;
            case HIDP_TAG_PHY_MAX:
                gs->physical_max = decode_item_signed(data, size);
                break;
            case HIDP_TAG_UNIT_EXP:
                gs->unit_exp = decode_item_signed(data, size);
                break;
            case HIDP_TAG_UNIT:
                gs->unit = decode_item_unsigned(data, size);
                break;
            case HIDP_TAG_REPORT_SIZE:
                gs->report_size = decode_item_unsigned(data, size);
                if (gs->report_size > 32U) {
                    if (g_desc_stats.errors == 0U) {
                        g_desc_stats.first_error_offset = offset;
                    }
                    g_desc_stats.errors |= HIDP_DESC_ERR_BAD_REPORT_SIZE;
                }
                break;
            case HIDP_TAG_REPORT_COUNT:
                gs->report_count = decode_item_unsigned(data, size);
                break;
            case HIDP_TAG_REPORT_ID:
                gs->report_id = decode_item_unsigned(data, size);
                if (gs->report_id != 0U) {
                    g_desc_stats.has_report_ids = 1U;
                }
                break;
            case HIDP_TAG_PUSH:
                if (stack_top + 1U >= HIDP_MAX_GLOBAL_STACK) {
                    if (g_desc_stats.errors == 0U) {
                        g_desc_stats.first_error_offset = offset;
                    }
                    g_desc_stats.errors |= HIDP_DESC_ERR_STACK_OVERFLOW;
                } else {
                    copy_global_state(&g_global_stack[stack_top + 1U], gs);
                    stack_top++;
                }
                break;
            case HIDP_TAG_POP:
                if (stack_top == 0U) {
                    if (g_desc_stats.errors == 0U) {
                        g_desc_stats.first_error_offset = offset;
                    }
                    g_desc_stats.errors |= HIDP_DESC_ERR_STACK_UNDERFLOW;
                } else {
                    stack_top--;
                }
                break;
            default:
                break;
            }
        } else if (type == HIDP_ITEM_TYPE_LOCAL) {
            switch (tag) {
            case HIDP_TAG_USAGE:
                local_usage = decode_item_unsigned(data, size);
                local_has_usage = 1U;
                local_usage_count++;
                break;
            case HIDP_TAG_USAGE_MIN:
                local_usage_min = decode_item_unsigned(data, size);
                local_has_range = 1U;
                break;
            case HIDP_TAG_USAGE_MAX:
                local_usage_max = decode_item_unsigned(data, size);
                local_has_range = 1U;
                break;
            default:
                break;
            }
        } else if (type == HIDP_ITEM_TYPE_MAIN) {
            HidGlobalState *gs = &g_global_stack[stack_top];
            if (tag == HIDP_TAG_COLLECTION) {
                if (seen_top_coll == 0U) {
                    seen_top_coll = 1U;
                    g_desc_stats.top_usage_page = gs->usage_page;
                    g_desc_stats.top_usage = (local_has_usage != 0U) ? local_usage : 0U;
                }
                coll_depth++;
                g_desc_stats.coll_nodes++;
                if (coll_depth > g_desc_stats.max_coll_depth) {
                    g_desc_stats.max_coll_depth = coll_depth;
                }
                if (coll_depth > HIDP_MAX_COLL_DEPTH) {
                    if (g_desc_stats.errors == 0U) {
                        g_desc_stats.first_error_offset = offset;
                    }
                    g_desc_stats.errors |= HIDP_DESC_ERR_COLL_DEPTH;
                }
            } else if (tag == HIDP_TAG_ENDCOLLECTION) {
                if (coll_depth == 0U) {
                    if (g_desc_stats.errors == 0U) {
                        g_desc_stats.first_error_offset = offset;
                    }
                    g_desc_stats.errors |= HIDP_DESC_ERR_UNBALANCED_COLL;
                } else {
                    coll_depth--;
                }
            } else if (tag == HIDP_TAG_INPUT ||
                       tag == HIDP_TAG_OUTPUT ||
                       tag == HIDP_TAG_FEATURE) {
                uint32_t flags = decode_item_unsigned(data, size);
                uint32_t field_bits = gs->report_size * gs->report_count;
                uint32_t slot = get_or_add_report_id_slot(gs->report_id);
                uint32_t is_const = (flags & HIDP_FLAG_CONST) ? 1U : 0U;
                uint32_t is_button = (gs->report_size == 1U ||
                                      ((flags & HIDP_FLAG_VARIABLE) == 0U &&
                                       (gs->logical_min == 0 && gs->logical_max == 1)))
                                     ? 1U : 0U;
                uint32_t data_idx_add = 0U;

                if (tag == HIDP_TAG_INPUT) {
                    g_desc_stats.input_bits[slot] += field_bits;
                } else if (tag == HIDP_TAG_OUTPUT) {
                    g_desc_stats.output_bits[slot] += field_bits;
                } else {
                    g_desc_stats.feature_bits[slot] += field_bits;
                }

                if (is_const == 0U && gs->report_count > 0U && gs->report_size > 0U) {
                    if (local_has_range != 0U && local_usage_max >= local_usage_min) {
                        data_idx_add = (local_usage_max - local_usage_min) + 1U;
                    } else if (local_usage_count > 0U) {
                        data_idx_add = local_usage_count;
                    } else {
                        data_idx_add = 1U;
                    }
                    if (tag == HIDP_TAG_INPUT) {
                        if (is_button != 0U) {
                            g_desc_stats.in_button_caps++;
                        } else {
                            g_desc_stats.in_value_caps +=
                                (local_has_range != 0U || local_usage_count <= 1U)
                                ? 1U : local_usage_count;
                        }
                        g_desc_stats.in_data_indices += data_idx_add;
                    } else if (tag == HIDP_TAG_OUTPUT) {
                        if (is_button != 0U) {
                            g_desc_stats.out_button_caps++;
                        } else {
                            g_desc_stats.out_value_caps +=
                                (local_has_range != 0U || local_usage_count <= 1U)
                                ? 1U : local_usage_count;
                        }
                        g_desc_stats.out_data_indices += data_idx_add;
                    } else {
                        if (is_button != 0U) {
                            g_desc_stats.feat_button_caps++;
                        } else {
                            g_desc_stats.feat_value_caps +=
                                (local_has_range != 0U || local_usage_count <= 1U)
                                ? 1U : local_usage_count;
                        }
                        g_desc_stats.feat_data_indices += data_idx_add;
                    }
                }
            }

            /* Local items are cleared after every main item. */
            local_usage = 0U;
            local_usage_min = 0U;
            local_usage_max = 0U;
            local_has_usage = 0U;
            local_has_range = 0U;
            local_usage_count = 0U;
        }

        offset = next;
    }

    g_desc_stats.final_coll_depth = coll_depth;
    g_desc_stats.final_stack_depth = stack_top;

    if (coll_depth != 0U) {
        g_desc_stats.errors |= HIDP_DESC_ERR_UNBALANCED_COLL;
    }
    if (stack_top != 0U) {
        g_desc_stats.errors |= HIDP_DESC_ERR_STACK_UNDERFLOW;
    }

    return g_desc_stats.errors;
}

/* Write a 64-byte HIDP_CAPS derived from the most recent hidp_desc_validate() call. */
WASM_EXPORT uint32_t hidp_desc_get_caps(uint32_t out_caps_ptr, uint32_t out_caps_len) {
    uint32_t in_len = max_report_byte_len(g_desc_stats.input_bits,
                                          g_desc_stats.report_id_count,
                                          g_desc_stats.has_report_ids);
    uint32_t out_len = max_report_byte_len(g_desc_stats.output_bits,
                                           g_desc_stats.report_id_count,
                                           g_desc_stats.has_report_ids);
    uint32_t feat_len = max_report_byte_len(g_desc_stats.feature_bits,
                                            g_desc_stats.report_id_count,
                                            g_desc_stats.has_report_ids);
    return hidp_caps_encode(
        out_caps_ptr, out_caps_len,
        g_desc_stats.top_usage,
        g_desc_stats.top_usage_page,
        in_len, out_len, feat_len,
        g_desc_stats.coll_nodes,
        g_desc_stats.in_button_caps, g_desc_stats.in_value_caps, g_desc_stats.in_data_indices,
        g_desc_stats.out_button_caps, g_desc_stats.out_value_caps, g_desc_stats.out_data_indices,
        g_desc_stats.feat_button_caps, g_desc_stats.feat_value_caps, g_desc_stats.feat_data_indices
    );
}

/* Accessor for descriptor validation / step statistics (index 0..17). */
WASM_EXPORT uint32_t hidp_desc_get_stat(uint32_t which) {
    switch (which) {
    case 0U:  return g_desc_stats.total_items;
    case 1U:  return g_desc_stats.short_items;
    case 2U:  return g_desc_stats.long_items;
    case 3U:  return g_desc_stats.max_coll_depth;
    case 4U:  return g_desc_stats.coll_nodes;
    case 5U:  return g_desc_stats.final_coll_depth;
    case 6U:  return g_desc_stats.final_stack_depth;
    case 7U:  return g_desc_stats.errors;
    case 8U:  return g_desc_stats.has_report_ids;
    case 9U:  return g_desc_stats.first_error_offset;
    case 10U: return g_desc_stats.last_item_offset;
    case 11U: return g_desc_stats.last_item_prefix;
    case 12U: return g_desc_stats.last_item_size;
    case 13U: return g_desc_stats.last_item_type;
    case 14U: return g_desc_stats.last_item_tag;
    case 15U: return g_desc_stats.top_usage_page;
    case 16U: return g_desc_stats.top_usage;
    case 17U: return g_desc_stats.report_id_count;
    default:  return 0U;
    }
}

/* ---- Bitfield extract/insert helpers (query.c HidP_ExtractData / HidP_InsertData) ---- */

/*
 * Extracts bit_count (1..32) bits starting at absolute bit_offset in little-endian
 * bit order from report[0..report_len-1]. Returns 0 on invalid arguments.
 */
WASM_EXPORT uint32_t hidp_extract_bits_u32(
    uint32_t report_ptr,
    uint32_t report_len,
    uint32_t bit_offset,
    uint32_t bit_count
) {
    const uint8_t *report;
    uint32_t i;
    uint32_t val = 0U;

    if (report_ptr == 0U || bit_count == 0U || bit_count > 32U) {
        return 0U;
    }
    if (((bit_offset + bit_count + 7U) >> 3) > report_len) {
        return 0U;
    }
    report = (const uint8_t *)(uintptr_t)report_ptr;
    for (i = 0U; i < bit_count; i++) {
        uint32_t pos = bit_offset + i;
        uint32_t byte_idx = pos >> 3;
        uint32_t bit_idx = pos & 7U;
        if ((report[byte_idx] & (1U << bit_idx)) != 0U) {
            val |= (1U << i);
        }
    }
    return val;
}

/*
 * Extracts a signed bitfield of width bit_count (1..32), sign-extending when
 * logical_min < 0 (matching HidP_GetScaledUsageValue / HidP_GetUsageValue).
 */
WASM_EXPORT int32_t hidp_extract_bits_s32(
    uint32_t report_ptr,
    uint32_t report_len,
    uint32_t bit_offset,
    uint32_t bit_count,
    int32_t  logical_min
) {
    uint32_t raw = hidp_extract_bits_u32(report_ptr, report_len, bit_offset, bit_count);
    if (logical_min < 0) {
        return sign_extend_n(raw, bit_count);
    }
    return (int32_t)raw;
}

/*
 * Inserts bit_count (1..32) bits of value starting at bit_offset in little-endian
 * bit order into report[0..report_len-1]. Returns HIDP_STATUS_SUCCESS or
 * HIDP_STATUS_INVALID_REPORT_LENGTH.
 */
WASM_EXPORT uint32_t hidp_insert_bits_u32(
    uint32_t report_ptr,
    uint32_t report_len,
    uint32_t bit_offset,
    uint32_t bit_count,
    uint32_t value
) {
    uint8_t *report;
    uint32_t i;

    if (report_ptr == 0U || bit_count == 0U || bit_count > 32U) {
        return HIDP_STATUS_VALUE_OUT_OF_RANGE;
    }
    if (((bit_offset + bit_count + 7U) >> 3) > report_len) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    report = (uint8_t *)(uintptr_t)report_ptr;
    for (i = 0U; i < bit_count; i++) {
        uint32_t pos = bit_offset + i;
        uint32_t byte_idx = pos >> 3;
        uint32_t bit_idx = pos & 7U;
        uint8_t mask = (uint8_t)(1U << bit_idx);
        if ((value & (1U << i)) != 0U) {
            report[byte_idx] |= mask;
        } else {
            report[byte_idx] &= (uint8_t)(~mask);
        }
    }
    return HIDP_STATUS_SUCCESS;
}

/*
 * Range-checked signed/unsigned insert matching HidP_SetUsageValue().
 * Returns HIDP_STATUS_VALUE_OUT_OF_RANGE if logical_min < logical_max and
 * value falls outside [logical_min, logical_max].
 */
WASM_EXPORT uint32_t hidp_set_usage_value_checked(
    uint32_t report_ptr,
    uint32_t report_len,
    uint32_t bit_offset,
    uint32_t bit_count,
    int32_t  value,
    int32_t  logical_min,
    int32_t  logical_max
) {
    uint32_t mask;
    if (bit_count == 0U || bit_count > 32U) {
        return HIDP_STATUS_VALUE_OUT_OF_RANGE;
    }
    if (logical_min < logical_max) {
        if (value < logical_min || value > logical_max) {
            return HIDP_STATUS_VALUE_OUT_OF_RANGE;
        }
    }
    mask = (bit_count == 32U) ? 0xFFFFFFFFU : ((1U << bit_count) - 1U);
    return hidp_insert_bits_u32(
        report_ptr, report_len, bit_offset, bit_count, ((uint32_t)value) & mask
    );
}

/* ---- Button bit-array extractor (query.c HidP_GetUsages) ---- */

/*
 * Scans a contiguous 1-bit button array in report[0..report_len-1] starting at
 * bit_offset for button_count bits. For each set bit i, writes uint16_t
 * (usage_min + i) into out_usages_ptr (capacity max_usages entries).
 * Writes the total number of active buttons found to out_count_ptr if non-zero.
 * Returns HIDP_STATUS_BUFFER_TOO_SMALL if more buttons are set than max_usages,
 * HIDP_STATUS_INVALID_REPORT_LENGTH if the bitfield extends past report_len,
 * or HIDP_STATUS_SUCCESS otherwise.
 */
WASM_EXPORT uint32_t hidp_extract_active_buttons(
    uint32_t report_ptr,
    uint32_t report_len,
    uint32_t bit_offset,
    uint32_t button_count,
    uint32_t usage_min,
    uint32_t out_usages_ptr,
    uint32_t max_usages,
    uint32_t out_count_ptr
) {
    const uint8_t *report;
    uint8_t *out_usages;
    uint32_t i;
    uint32_t active = 0U;

    if (report_ptr == 0U || button_count == 0U) {
        if (out_count_ptr != 0U) {
            write_u32_le((uint8_t *)(uintptr_t)out_count_ptr, 0U);
        }
        return HIDP_STATUS_SUCCESS;
    }
    if (((bit_offset + button_count + 7U) >> 3) > report_len) {
        return HIDP_STATUS_INVALID_REPORT_LENGTH;
    }
    report = (const uint8_t *)(uintptr_t)report_ptr;
    out_usages = (uint8_t *)(uintptr_t)out_usages_ptr;

    for (i = 0U; i < button_count; i++) {
        uint32_t pos = bit_offset + i;
        uint32_t byte_idx = pos >> 3;
        uint32_t bit_idx = pos & 7U;
        if ((report[byte_idx] & (1U << bit_idx)) != 0U) {
            if (out_usages_ptr != 0U && active < max_usages) {
                write_u16_le(out_usages + (active << 1), (uint16_t)(usage_min + i));
            }
            active++;
        }
    }

    if (out_count_ptr != 0U) {
        write_u32_le((uint8_t *)(uintptr_t)out_count_ptr, active);
    }
    if (active > max_usages) {
        return HIDP_STATUS_BUFFER_TOO_SMALL;
    }
    return HIDP_STATUS_SUCCESS;
}

/* Counts active bits in a button bit-array without writing a usage list. */
WASM_EXPORT uint32_t hidp_count_active_buttons(
    uint32_t report_ptr,
    uint32_t report_len,
    uint32_t bit_offset,
    uint32_t button_count
) {
    const uint8_t *report;
    uint32_t i;
    uint32_t active = 0U;

    if (report_ptr == 0U || button_count == 0U) {
        return 0U;
    }
    if (((bit_offset + button_count + 7U) >> 3) > report_len) {
        return 0U;
    }
    report = (const uint8_t *)(uintptr_t)report_ptr;
    for (i = 0U; i < button_count; i++) {
        uint32_t pos = bit_offset + i;
        if ((report[pos >> 3] & (1U << (pos & 7U))) != 0U) {
            active++;
        }
    }
    return active;
}
