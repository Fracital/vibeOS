/*
 * Standalone USB HID 1.11 Report Descriptor parser and Boot Protocol
 * Keyboard/Mouse codec for freestanding wasm32.
 *
 * Specifications:
 *   - Device Class Definition for Human Interface Devices (HID) 1.11:
 *       Section 6.2.1  HID Descriptor (bDescriptorType 0x21, 9+ bytes)
 *       Section 6.2.2  Report Descriptor (short and long items)
 *       Section 8.1    Report Format (little-endian bitfields)
 *       Appendix B.1   Boot Protocol Keyboard (8-byte report)
 *       Appendix B.2   Boot Protocol Mouse (3/4-byte report)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Byte loops only (no memcpy/memset/memcmp imports).
 *   - uint8_t / uint32_t exported parameters (avoid signext i8 ABI issues).
 *   - No 64-bit multiply/divide patterns that emit __multi3.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and status codes ---- */

#define HID_REPORT_ABI_VERSION   0x00010000u

#define HID_OK                   0
#define HID_ERR_INVALID         -1
#define HID_ERR_TRUNCATED       -2
#define HID_ERR_BAD_TYPE        -3
#define HID_ERR_BAD_LENGTH      -4
#define HID_ERR_BUF_SMALL       -5
#define HID_ERR_BAD_ITEM        -6
#define HID_ERR_UNBALANCED      -7
#define HID_ERR_DEPTH_OVERFLOW  -8
#define HID_ERR_STACK_UNDERFLOW -9
#define HID_ERR_STACK_OVERFLOW  -10
#define HID_ERR_ID_OVERFLOW     -11
#define HID_ERR_OUT_OF_RANGE    -12
#define HID_ERR_NOT_FOUND       -13

/* ---- USB HID Descriptor constants (HID 1.11 Section 6.2.1) ---- */

#define USB_DESC_TYPE_HID        0x21u
#define USB_DESC_TYPE_REPORT     0x22u
#define USB_DESC_TYPE_PHYSICAL   0x23u
#define HID_DESC_LEN_MIN         9u
#define HID_DESC_HEADER_LEN      6u
#define HID_DESC_ENTRY_LEN       3u

/* ---- HID Report Descriptor item constants (HID 1.11 Section 6.2.2) ---- */

#define HID_LONG_ITEM_PREFIX     0xFEu

#define HID_ITEM_TYPE_MAIN       0u
#define HID_ITEM_TYPE_GLOBAL     1u
#define HID_ITEM_TYPE_LOCAL      2u
#define HID_ITEM_TYPE_RESERVED   3u

/* Main item tags */
#define HID_TAG_INPUT            0x08u
#define HID_TAG_OUTPUT           0x09u
#define HID_TAG_COLLECTION       0x0Au
#define HID_TAG_FEATURE          0x0Bu
#define HID_TAG_END_COLLECTION   0x0Cu

/* Global item tags */
#define HID_TAG_USAGE_PAGE       0x00u
#define HID_TAG_LOGICAL_MIN      0x01u
#define HID_TAG_LOGICAL_MAX      0x02u
#define HID_TAG_PHYSICAL_MIN     0x03u
#define HID_TAG_PHYSICAL_MAX     0x04u
#define HID_TAG_UNIT_EXPONENT    0x05u
#define HID_TAG_UNIT             0x06u
#define HID_TAG_REPORT_SIZE      0x07u
#define HID_TAG_REPORT_ID        0x08u
#define HID_TAG_REPORT_COUNT     0x09u
#define HID_TAG_PUSH             0x0Au
#define HID_TAG_POP              0x0Bu

/* Local item tags */
#define HID_TAG_USAGE            0x00u
#define HID_TAG_USAGE_MIN        0x01u
#define HID_TAG_USAGE_MAX        0x02u
#define HID_TAG_DESIGNATOR_INDEX 0x03u
#define HID_TAG_DESIGNATOR_MIN   0x04u
#define HID_TAG_DESIGNATOR_MAX   0x05u
#define HID_TAG_STRING_INDEX     0x07u
#define HID_TAG_STRING_MIN       0x08u
#define HID_TAG_STRING_MAX       0x09u
#define HID_TAG_DELIMITER        0x0Au

/* Collection types */
#define HID_COLL_PHYSICAL        0x00u
#define HID_COLL_APPLICATION     0x01u
#define HID_COLL_LOGICAL         0x02u
#define HID_COLL_REPORT          0x03u
#define HID_COLL_NAMED_ARRAY     0x04u
#define HID_COLL_USAGE_SWITCH    0x05u
#define HID_COLL_USAGE_MODIFIER  0x06u

/* Report kinds */
#define HID_REPORT_INPUT         0u
#define HID_REPORT_OUTPUT        1u
#define HID_REPORT_FEATURE       2u

/* ---- Boot Protocol Keyboard constants (HID 1.11 Appendix B.1) ---- */

#define HID_KBD_REPORT_LEN       8u
#define HID_KBD_MAX_KEYS         6u

#define HID_KBD_MOD_LCTRL        0x01u
#define HID_KBD_MOD_LSHIFT       0x02u
#define HID_KBD_MOD_LALT         0x04u
#define HID_KBD_MOD_LGUI         0x08u
#define HID_KBD_MOD_RCTRL        0x10u
#define HID_KBD_MOD_RSHIFT       0x20u
#define HID_KBD_MOD_RALT         0x40u
#define HID_KBD_MOD_RGUI         0x80u

#define HID_KBD_ERR_ROLLOVER     0x01u
#define HID_KBD_ERR_POST_FAIL    0x02u
#define HID_KBD_ERR_UNDEFINED    0x03u

/* ---- Boot Protocol Mouse constants (HID 1.11 Appendix B.2) ---- */

#define HID_MOUSE_REPORT_LEN_STD   3u
#define HID_MOUSE_REPORT_LEN_WHEEL 4u

#define HID_MOUSE_BTN_LEFT       0x01u
#define HID_MOUSE_BTN_RIGHT      0x02u
#define HID_MOUSE_BTN_MIDDLE     0x04u

/* ---- Static buffer and state limits ---- */

#define HID_SCRATCH_SIZE         4096u
#define HID_OUT_SIZE             1024u
#define HID_MAX_GLOBAL_STACK     8u
#define HID_MAX_COLL_DEPTH       16u
#define HID_MAX_REPORT_IDS       32u

static uint8_t g_hid_scratch[HID_SCRATCH_SIZE];
static uint8_t g_hid_out[HID_OUT_SIZE];

/* ---- Freestanding byte helpers (no libc imports) ---- */

INTERNAL void hid_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL uint16_t hid_read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL void hid_write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL uint32_t hid_read_le_n(const uint8_t *p, uint32_t n) {
    uint32_t v = 0u;
    uint32_t i;
    for (i = 0u; i < n && i < 4u; i++) {
        v |= ((uint32_t)p[i]) << (i * 8u);
    }
    return v;
}

INTERNAL int32_t hid_sign_extend(uint32_t val, uint32_t bits) {
    if (bits == 0u) {
        return 0;
    }
    if (bits >= 32u) {
        return (int32_t)val;
    }
    uint32_t shift = 32u - bits;
    return ((int32_t)(val << shift)) >> shift;
}

INTERNAL int32_t hid_sign_extend_bytes(uint32_t val, uint32_t nbytes) {
    if (nbytes == 0u) {
        return 0;
    }
    if (nbytes >= 4u) {
        return (int32_t)val;
    }
    return hid_sign_extend(val, nbytes * 8u);
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT uint32_t hid_abi_version(void) {
    return HID_REPORT_ABI_VERSION;
}

WASM_EXPORT uint32_t hid_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_hid_scratch;
}

WASM_EXPORT uint32_t hid_scratch_size(void) {
    return HID_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t hid_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_hid_out;
}

WASM_EXPORT uint32_t hid_out_size(void) {
    return HID_OUT_SIZE;
}

/* ---- 1. HID Descriptor (9 bytes) encode/decode ---- */

typedef struct {
    uint8_t  bLength;
    uint8_t  bDescriptorType;
    uint16_t bcdHID;
    uint8_t  bCountryCode;
    uint8_t  bNumDescriptors;
    uint8_t  bReportDescriptorType;
    uint16_t wDescriptorLength;
} HidDescState;

static HidDescState g_hid_desc;

INTERNAL void hid_reset_desc_state(void) {
    g_hid_desc.bLength = 0u;
    g_hid_desc.bDescriptorType = 0u;
    g_hid_desc.bcdHID = 0u;
    g_hid_desc.bCountryCode = 0u;
    g_hid_desc.bNumDescriptors = 0u;
    g_hid_desc.bReportDescriptorType = 0u;
    g_hid_desc.wDescriptorLength = 0u;
}

/*
 * Decodes the standard 9-byte (or longer with extra class descriptors) HID
 * descriptor. Validates bLength >= 9, bDescriptorType == 0x21,
 * bNumDescriptors >= 1, and bLength == 6 + 3 * bNumDescriptors.
 */
WASM_EXPORT int32_t hid_desc_decode(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    hid_reset_desc_state();

    if (buf == NULL || len < HID_DESC_LEN_MIN) {
        return HID_ERR_TRUNCATED;
    }

    uint8_t blen = buf[0];
    uint8_t btype = buf[1];
    uint8_t num = buf[5];

    if (btype != USB_DESC_TYPE_HID) {
        return HID_ERR_BAD_TYPE;
    }
    if (blen < HID_DESC_LEN_MIN || (uint32_t)blen > len) {
        return HID_ERR_BAD_LENGTH;
    }
    if (num == 0u) {
        return HID_ERR_BAD_LENGTH;
    }

    uint32_t expected_len = HID_DESC_HEADER_LEN + (uint32_t)num * HID_DESC_ENTRY_LEN;
    if ((uint32_t)blen != expected_len) {
        return HID_ERR_BAD_LENGTH;
    }

    g_hid_desc.bLength = blen;
    g_hid_desc.bDescriptorType = btype;
    g_hid_desc.bcdHID = hid_read_le16(&buf[2]);
    g_hid_desc.bCountryCode = buf[4];
    g_hid_desc.bNumDescriptors = num;
    g_hid_desc.bReportDescriptorType = buf[6];
    g_hid_desc.wDescriptorLength = hid_read_le16(&buf[7]);

    return HID_OK;
}

/*
 * Encodes a 9-byte USB HID 1.11 descriptor into out_ptr.
 * Returns 9 on success, or negative error code.
 */
WASM_EXPORT int32_t hid_desc_encode(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t bcd_hid,
    uint32_t country_code,
    uint32_t report_desc_len
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == NULL || out_cap < HID_DESC_LEN_MIN) {
        return HID_ERR_BUF_SMALL;
    }
    if (report_desc_len > 0xFFFFu) {
        return HID_ERR_OUT_OF_RANGE;
    }

    out[0] = HID_DESC_LEN_MIN;
    out[1] = USB_DESC_TYPE_HID;
    hid_write_le16(&out[2], (uint16_t)(bcd_hid & 0xFFFFu));
    out[4] = (uint8_t)(country_code & 0xFFu);
    out[5] = 1u;
    out[6] = USB_DESC_TYPE_REPORT;
    hid_write_le16(&out[7], (uint16_t)(report_desc_len & 0xFFFFu));

    return (int32_t)HID_DESC_LEN_MIN;
}

WASM_EXPORT uint32_t hid_desc_get_length(void) { return g_hid_desc.bLength; }
WASM_EXPORT uint32_t hid_desc_get_type(void) { return g_hid_desc.bDescriptorType; }
WASM_EXPORT uint32_t hid_desc_get_bcd_hid(void) { return g_hid_desc.bcdHID; }
WASM_EXPORT uint32_t hid_desc_get_country_code(void) { return g_hid_desc.bCountryCode; }
WASM_EXPORT uint32_t hid_desc_get_num_descriptors(void) { return g_hid_desc.bNumDescriptors; }
WASM_EXPORT uint32_t hid_desc_get_report_desc_type(void) { return g_hid_desc.bReportDescriptorType; }
WASM_EXPORT uint32_t hid_desc_get_report_desc_len(void) { return g_hid_desc.wDescriptorLength; }

/* ---- 2. Short and Long Item Prefix Decoder ---- */

typedef struct {
    uint32_t is_long;
    uint32_t bSize;
    uint32_t bType;
    uint32_t bTag;
    uint32_t total_len;
    uint32_t data_offset;
    uint32_t uval;
    int32_t  sval;
} HidItemState;

static HidItemState g_hid_item;

INTERNAL void hid_reset_item_state(void) {
    g_hid_item.is_long = 0u;
    g_hid_item.bSize = 0u;
    g_hid_item.bType = 0u;
    g_hid_item.bTag = 0u;
    g_hid_item.total_len = 0u;
    g_hid_item.data_offset = 0u;
    g_hid_item.uval = 0u;
    g_hid_item.sval = 0;
}

/*
 * Decodes one HID report descriptor item (short or long) starting at offset.
 * Populates g_hid_item and returns total item byte length (> 0) on success,
 * or a negative error code on failure.
 */
WASM_EXPORT int32_t hid_item_decode(uint32_t ptr, uint32_t len, uint32_t offset) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    hid_reset_item_state();

    if (buf == NULL || offset >= len) {
        return HID_ERR_TRUNCATED;
    }

    uint8_t prefix = buf[offset];
    if (prefix == HID_LONG_ITEM_PREFIX) {
        if (offset + 3u > len) {
            return HID_ERR_TRUNCATED;
        }
        uint32_t data_len = (uint32_t)buf[offset + 1u];
        uint32_t long_tag = (uint32_t)buf[offset + 2u];
        uint32_t total = 3u + data_len;
        if (total > len - offset) {
            return HID_ERR_TRUNCATED;
        }
        g_hid_item.is_long = 1u;
        g_hid_item.bSize = data_len;
        g_hid_item.bType = HID_ITEM_TYPE_RESERVED;
        g_hid_item.bTag = long_tag;
        g_hid_item.total_len = total;
        g_hid_item.data_offset = offset + 3u;
        if (data_len > 0u && data_len <= 4u) {
            g_hid_item.uval = hid_read_le_n(&buf[offset + 3u], data_len);
            g_hid_item.sval = hid_sign_extend_bytes(g_hid_item.uval, data_len);
        }
        return (int32_t)total;
    }

    uint32_t size_code = (uint32_t)(prefix & 0x03u);
    uint32_t bsize = (size_code == 3u) ? 4u : size_code;
    uint32_t btype = (uint32_t)((prefix >> 2) & 0x03u);
    uint32_t btag = (uint32_t)((prefix >> 4) & 0x0Fu);

    if (btype == HID_ITEM_TYPE_RESERVED) {
        return HID_ERR_BAD_TYPE;
    }

    uint32_t total = 1u + bsize;
    if (total > len - offset) {
        return HID_ERR_TRUNCATED;
    }

    uint32_t uval = hid_read_le_n(&buf[offset + 1u], bsize);
    int32_t sval = hid_sign_extend_bytes(uval, bsize);

    g_hid_item.is_long = 0u;
    g_hid_item.bSize = bsize;
    g_hid_item.bType = btype;
    g_hid_item.bTag = btag;
    g_hid_item.total_len = total;
    g_hid_item.data_offset = offset + 1u;
    g_hid_item.uval = uval;
    g_hid_item.sval = sval;

    return (int32_t)total;
}

WASM_EXPORT uint32_t hid_item_is_long(void) { return g_hid_item.is_long; }
WASM_EXPORT uint32_t hid_item_get_size(void) { return g_hid_item.bSize; }
WASM_EXPORT uint32_t hid_item_get_type(void) { return g_hid_item.bType; }
WASM_EXPORT uint32_t hid_item_get_tag(void) { return g_hid_item.bTag; }
WASM_EXPORT uint32_t hid_item_get_total_len(void) { return g_hid_item.total_len; }
WASM_EXPORT uint32_t hid_item_get_data_offset(void) { return g_hid_item.data_offset; }
WASM_EXPORT uint32_t hid_item_get_uval(void) { return g_hid_item.uval; }
WASM_EXPORT int32_t  hid_item_get_sval(void) { return g_hid_item.sval; }

/* ---- 3. Report Descriptor Walker and Validator ---- */

typedef struct {
    uint32_t usage_page;
    int32_t  logical_min;
    int32_t  logical_max;
    uint32_t report_size;
    uint32_t report_count;
    uint32_t report_id;
} HidGlobalState;

typedef struct {
    uint32_t used;
    uint32_t report_id;
    uint32_t input_bits;
    uint32_t output_bits;
    uint32_t feature_bits;
} HidReportSlot;

typedef struct {
    int32_t       status;
    uint32_t      error_offset;
    uint32_t      item_count;
    uint32_t      long_item_count;
    uint32_t      main_item_count;
    uint32_t      collection_count;
    uint32_t      coll_depth;
    uint32_t      max_coll_depth;
    uint32_t      has_report_id;
    uint32_t      report_id_count;
    uint32_t      max_input_bits;
    uint32_t      max_output_bits;
    uint32_t      max_feature_bits;
    uint32_t      top_usage_page;
    uint32_t      top_usage;
    uint32_t      last_usage;
    uint32_t      last_usage_min;
    uint32_t      last_usage_max;
    uint32_t      global_sp;
    HidGlobalState global;
    HidGlobalState global_stack[HID_MAX_GLOBAL_STACK];
    uint8_t        coll_types[HID_MAX_COLL_DEPTH];
    HidReportSlot  reports[HID_MAX_REPORT_IDS];
} HidWalkState;

static HidWalkState g_walk;

INTERNAL void hid_copy_global(HidGlobalState *dst, const HidGlobalState *src) {
    dst->usage_page = src->usage_page;
    dst->logical_min = src->logical_min;
    dst->logical_max = src->logical_max;
    dst->report_size = src->report_size;
    dst->report_count = src->report_count;
    dst->report_id = src->report_id;
}

INTERNAL void hid_reset_walk_state(void) {
    uint32_t i;
    hid_zero_bytes((uint8_t *)&g_walk, (uint32_t)sizeof(g_walk));
    for (i = 0u; i < HID_MAX_REPORT_IDS; i++) {
        g_walk.reports[i].used = 0u;
    }
}

INTERNAL HidReportSlot *hid_find_or_add_report(uint32_t report_id) {
    uint32_t i;
    for (i = 0u; i < g_walk.report_id_count; i++) {
        if (g_walk.reports[i].used && g_walk.reports[i].report_id == report_id) {
            return &g_walk.reports[i];
        }
    }
    if (g_walk.report_id_count >= HID_MAX_REPORT_IDS) {
        return NULL;
    }
    HidReportSlot *slot = &g_walk.reports[g_walk.report_id_count];
    slot->used = 1u;
    slot->report_id = report_id;
    slot->input_bits = 0u;
    slot->output_bits = 0u;
    slot->feature_bits = 0u;
    g_walk.report_id_count++;
    return slot;
}

INTERNAL int32_t hid_find_report_slot_index(uint32_t report_id) {
    uint32_t i;
    for (i = 0u; i < g_walk.report_id_count; i++) {
        if (g_walk.reports[i].used && g_walk.reports[i].report_id == report_id) {
            return (int32_t)i;
        }
    }
    return HID_ERR_NOT_FOUND;
}

INTERNAL void hid_update_max_bits(HidReportSlot *slot) {
    if (slot->input_bits > g_walk.max_input_bits) {
        g_walk.max_input_bits = slot->input_bits;
    }
    if (slot->output_bits > g_walk.max_output_bits) {
        g_walk.max_output_bits = slot->output_bits;
    }
    if (slot->feature_bits > g_walk.max_feature_bits) {
        g_walk.max_feature_bits = slot->feature_bits;
    }
}

INTERNAL int32_t hid_add_report_bits(uint32_t kind, uint32_t report_id, uint32_t size, uint32_t count) {
    if (size == 0u || count == 0u) {
        return HID_OK;
    }
    if (count > 0xFFFFFFFFu / size) {
        return HID_ERR_OUT_OF_RANGE;
    }
    uint32_t field_bits = size * count;
    HidReportSlot *slot = hid_find_or_add_report(report_id);
    if (slot == NULL) {
        return HID_ERR_ID_OVERFLOW;
    }

    if (kind == HID_REPORT_INPUT) {
        if (slot->input_bits > 0xFFFFFFFFu - field_bits) {
            return HID_ERR_OUT_OF_RANGE;
        }
        slot->input_bits += field_bits;
    } else if (kind == HID_REPORT_OUTPUT) {
        if (slot->output_bits > 0xFFFFFFFFu - field_bits) {
            return HID_ERR_OUT_OF_RANGE;
        }
        slot->output_bits += field_bits;
    } else {
        if (slot->feature_bits > 0xFFFFFFFFu - field_bits) {
            return HID_ERR_OUT_OF_RANGE;
        }
        slot->feature_bits += field_bits;
    }

    hid_update_max_bits(slot);
    return HID_OK;
}

/*
 * Walks and validates an entire HID report descriptor.
 * Tracks collection nesting depth, per-Report-ID Input/Output/Feature bit
 * sizes, balanced Collection/EndCollection, Push/Pop stack balance, and
 * truncated/invalid items.
 */
WASM_EXPORT int32_t hid_report_walk(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    hid_reset_walk_state();

    if (buf == NULL || len == 0u) {
        g_walk.status = HID_ERR_TRUNCATED;
        g_walk.error_offset = 0u;
        return HID_ERR_TRUNCATED;
    }

    uint32_t offset = 0u;
    uint32_t has_top_usage = 0u;
    uint32_t local_usage = 0u;
    uint32_t local_has_usage = 0u;

    while (offset < len) {
        int32_t step = hid_item_decode(ptr, len, offset);
        if (step <= 0) {
            g_walk.status = step;
            g_walk.error_offset = offset;
            return step;
        }

        g_walk.item_count++;
        if (g_hid_item.is_long) {
            g_walk.long_item_count++;
            offset += (uint32_t)step;
            continue;
        }

        uint32_t btype = g_hid_item.bType;
        uint32_t btag = g_hid_item.bTag;
        uint32_t uval = g_hid_item.uval;
        int32_t  sval = g_hid_item.sval;

        if (btype == HID_ITEM_TYPE_GLOBAL) {
            switch (btag) {
                case HID_TAG_USAGE_PAGE:
                    g_walk.global.usage_page = uval;
                    if (g_walk.top_usage_page == 0u && g_walk.coll_depth == 0u) {
                        g_walk.top_usage_page = uval;
                    }
                    break;
                case HID_TAG_LOGICAL_MIN:
                    g_walk.global.logical_min = sval;
                    break;
                case HID_TAG_LOGICAL_MAX:
                    g_walk.global.logical_max = sval;
                    break;
                case HID_TAG_REPORT_SIZE:
                    g_walk.global.report_size = uval;
                    break;
                case HID_TAG_REPORT_ID:
                    if (uval == 0u || uval > 255u) {
                        g_walk.status = HID_ERR_BAD_ITEM;
                        g_walk.error_offset = offset;
                        return HID_ERR_BAD_ITEM;
                    }
                    g_walk.global.report_id = uval;
                    g_walk.has_report_id = 1u;
                    break;
                case HID_TAG_REPORT_COUNT:
                    g_walk.global.report_count = uval;
                    break;
                case HID_TAG_PUSH:
                    if (g_walk.global_sp >= HID_MAX_GLOBAL_STACK) {
                        g_walk.status = HID_ERR_STACK_OVERFLOW;
                        g_walk.error_offset = offset;
                        return HID_ERR_STACK_OVERFLOW;
                    }
                    hid_copy_global(&g_walk.global_stack[g_walk.global_sp], &g_walk.global);
                    g_walk.global_sp++;
                    break;
                case HID_TAG_POP:
                    if (g_walk.global_sp == 0u) {
                        g_walk.status = HID_ERR_STACK_UNDERFLOW;
                        g_walk.error_offset = offset;
                        return HID_ERR_STACK_UNDERFLOW;
                    }
                    g_walk.global_sp--;
                    hid_copy_global(&g_walk.global, &g_walk.global_stack[g_walk.global_sp]);
                    break;
                default:
                    break;
            }
        } else if (btype == HID_ITEM_TYPE_LOCAL) {
            switch (btag) {
                case HID_TAG_USAGE:
                    local_usage = uval;
                    local_has_usage = 1u;
                    g_walk.last_usage = uval;
                    if (!has_top_usage && g_walk.coll_depth == 0u) {
                        g_walk.top_usage = uval;
                        has_top_usage = 1u;
                    }
                    break;
                case HID_TAG_USAGE_MIN:
                    g_walk.last_usage_min = uval;
                    break;
                case HID_TAG_USAGE_MAX:
                    g_walk.last_usage_max = uval;
                    break;
                default:
                    break;
            }
        } else if (btype == HID_ITEM_TYPE_MAIN) {
            g_walk.main_item_count++;
            int32_t rc = HID_OK;

            switch (btag) {
                case HID_TAG_INPUT:
                    rc = hid_add_report_bits(
                        HID_REPORT_INPUT,
                        g_walk.global.report_id,
                        g_walk.global.report_size,
                        g_walk.global.report_count
                    );
                    break;
                case HID_TAG_OUTPUT:
                    rc = hid_add_report_bits(
                        HID_REPORT_OUTPUT,
                        g_walk.global.report_id,
                        g_walk.global.report_size,
                        g_walk.global.report_count
                    );
                    break;
                case HID_TAG_FEATURE:
                    rc = hid_add_report_bits(
                        HID_REPORT_FEATURE,
                        g_walk.global.report_id,
                        g_walk.global.report_size,
                        g_walk.global.report_count
                    );
                    break;
                case HID_TAG_COLLECTION:
                    if (g_walk.coll_depth >= HID_MAX_COLL_DEPTH) {
                        g_walk.status = HID_ERR_DEPTH_OVERFLOW;
                        g_walk.error_offset = offset;
                        return HID_ERR_DEPTH_OVERFLOW;
                    }
                    g_walk.coll_types[g_walk.coll_depth] = (uint8_t)(uval & 0xFFu);
                    g_walk.coll_depth++;
                    g_walk.collection_count++;
                    if (g_walk.coll_depth > g_walk.max_coll_depth) {
                        g_walk.max_coll_depth = g_walk.coll_depth;
                    }
                    if (!has_top_usage && local_has_usage) {
                        g_walk.top_usage = local_usage;
                        has_top_usage = 1u;
                    }
                    break;
                case HID_TAG_END_COLLECTION:
                    if (g_walk.coll_depth == 0u) {
                        g_walk.status = HID_ERR_UNBALANCED;
                        g_walk.error_offset = offset;
                        return HID_ERR_UNBALANCED;
                    }
                    g_walk.coll_depth--;
                    break;
                default:
                    rc = HID_ERR_BAD_ITEM;
                    break;
            }

            if (rc != HID_OK) {
                g_walk.status = rc;
                g_walk.error_offset = offset;
                return rc;
            }

            /* Local item table is cleared after every Main item. */
            local_usage = 0u;
            local_has_usage = 0u;
        }

        offset += (uint32_t)step;
    }

    if (g_walk.coll_depth != 0u) {
        g_walk.status = HID_ERR_UNBALANCED;
        g_walk.error_offset = len;
        return HID_ERR_UNBALANCED;
    }

    g_walk.status = HID_OK;
    return HID_OK;
}

WASM_EXPORT int32_t  hid_walk_get_status(void) { return g_walk.status; }
WASM_EXPORT uint32_t hid_walk_get_error_offset(void) { return g_walk.error_offset; }
WASM_EXPORT uint32_t hid_walk_get_item_count(void) { return g_walk.item_count; }
WASM_EXPORT uint32_t hid_walk_get_long_item_count(void) { return g_walk.long_item_count; }
WASM_EXPORT uint32_t hid_walk_get_main_item_count(void) { return g_walk.main_item_count; }
WASM_EXPORT uint32_t hid_walk_get_collection_count(void) { return g_walk.collection_count; }
WASM_EXPORT uint32_t hid_walk_get_final_depth(void) { return g_walk.coll_depth; }
WASM_EXPORT uint32_t hid_walk_get_max_depth(void) { return g_walk.max_coll_depth; }
WASM_EXPORT uint32_t hid_walk_has_report_id(void) { return g_walk.has_report_id; }
WASM_EXPORT uint32_t hid_walk_get_report_id_count(void) { return g_walk.report_id_count; }
WASM_EXPORT uint32_t hid_walk_get_report_id_at(uint32_t idx) {
    if (idx >= g_walk.report_id_count) {
        return 0xFFFFFFFFu;
    }
    return g_walk.reports[idx].report_id;
}
WASM_EXPORT uint32_t hid_walk_get_max_input_bits(void) { return g_walk.max_input_bits; }
WASM_EXPORT uint32_t hid_walk_get_max_output_bits(void) { return g_walk.max_output_bits; }
WASM_EXPORT uint32_t hid_walk_get_max_feature_bits(void) { return g_walk.max_feature_bits; }
WASM_EXPORT uint32_t hid_walk_get_top_usage_page(void) { return g_walk.top_usage_page; }
WASM_EXPORT uint32_t hid_walk_get_top_usage(void) { return g_walk.top_usage; }
WASM_EXPORT uint32_t hid_walk_get_global_sp(void) { return g_walk.global_sp; }

WASM_EXPORT uint32_t hid_walk_get_report_bits(uint32_t report_id, uint32_t kind) {
    int32_t idx = hid_find_report_slot_index(report_id);
    if (idx < 0) {
        return 0u;
    }
    if (kind == HID_REPORT_INPUT) {
        return g_walk.reports[idx].input_bits;
    }
    if (kind == HID_REPORT_OUTPUT) {
        return g_walk.reports[idx].output_bits;
    }
    if (kind == HID_REPORT_FEATURE) {
        return g_walk.reports[idx].feature_bits;
    }
    return 0u;
}

/*
 * Returns total report size on the wire in bytes (rounded up to whole bytes,
 * plus 1 byte when the descriptor uses Report IDs).
 */
WASM_EXPORT uint32_t hid_walk_get_report_wire_bytes(uint32_t report_id, uint32_t kind) {
    uint32_t bits = hid_walk_get_report_bits(report_id, kind);
    if (bits == 0u) {
        return 0u;
    }
    uint32_t bytes = (bits + 7u) >> 3;
    if (g_walk.has_report_id) {
        bytes += 1u;
    }
    return bytes;
}

/* ---- 4. Boot Protocol Keyboard 8-byte report encode/decode ---- */

typedef struct {
    uint8_t modifiers;
    uint8_t reserved;
    uint8_t keys[HID_KBD_MAX_KEYS];
    uint8_t rollover;
    uint8_t key_count;
} HidBootKbdState;

static HidBootKbdState g_kbd;

INTERNAL void hid_reset_kbd_state(void) {
    uint32_t i;
    g_kbd.modifiers = 0u;
    g_kbd.reserved = 0u;
    for (i = 0u; i < HID_KBD_MAX_KEYS; i++) {
        g_kbd.keys[i] = 0u;
    }
    g_kbd.rollover = 0u;
    g_kbd.key_count = 0u;
}

WASM_EXPORT uint32_t hid_kbd_is_rollover(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    if (buf == NULL || len < HID_KBD_REPORT_LEN) {
        return 0u;
    }
    for (i = 0u; i < HID_KBD_MAX_KEYS; i++) {
        if (buf[2u + i] == HID_KBD_ERR_ROLLOVER) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Encodes an 8-byte Boot Protocol Keyboard report.
 * keys_ptr may be 0 when key_count == 0.
 * If key_count > 6, writes rollover error (0x01) to all 6 key slots and
 * returns 8. Otherwise copies up to 6 key usages and zero-pads the rest.
 */
WASM_EXPORT int32_t hid_kbd_encode(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t modifiers,
    uint32_t keys_ptr,
    uint32_t key_count
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *keys = (const uint8_t *)(uintptr_t)keys_ptr;
    uint32_t i;

    if (out == NULL || out_cap < HID_KBD_REPORT_LEN) {
        return HID_ERR_BUF_SMALL;
    }
    if (key_count > 0u && key_count <= HID_KBD_MAX_KEYS && keys == NULL) {
        return HID_ERR_INVALID;
    }

    out[0] = (uint8_t)(modifiers & 0xFFu);
    out[1] = 0u;

    if (key_count > HID_KBD_MAX_KEYS) {
        for (i = 0u; i < HID_KBD_MAX_KEYS; i++) {
            out[2u + i] = HID_KBD_ERR_ROLLOVER;
        }
    } else {
        for (i = 0u; i < HID_KBD_MAX_KEYS; i++) {
            out[2u + i] = (i < key_count) ? keys[i] : 0u;
        }
    }

    return (int32_t)HID_KBD_REPORT_LEN;
}

/*
 * Decodes an 8-byte Boot Protocol Keyboard report into g_kbd.
 */
WASM_EXPORT int32_t hid_kbd_decode(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;

    hid_reset_kbd_state();
    if (buf == NULL || len < HID_KBD_REPORT_LEN) {
        return HID_ERR_TRUNCATED;
    }

    g_kbd.modifiers = buf[0];
    g_kbd.reserved = buf[1];

    uint8_t count = 0u;
    uint8_t rollover = 0u;
    for (i = 0u; i < HID_KBD_MAX_KEYS; i++) {
        uint8_t k = buf[2u + i];
        g_kbd.keys[i] = k;
        if (k == HID_KBD_ERR_ROLLOVER) {
            rollover = 1u;
        }
        if (k != 0u) {
            count++;
        }
    }
    g_kbd.rollover = rollover;
    g_kbd.key_count = count;

    return HID_OK;
}

WASM_EXPORT uint32_t hid_kbd_get_modifiers(void) { return g_kbd.modifiers; }
WASM_EXPORT uint32_t hid_kbd_get_reserved(void) { return g_kbd.reserved; }
WASM_EXPORT uint32_t hid_kbd_get_key(uint32_t idx) {
    if (idx >= HID_KBD_MAX_KEYS) {
        return 0u;
    }
    return g_kbd.keys[idx];
}
WASM_EXPORT uint32_t hid_kbd_get_key_count(void) { return g_kbd.key_count; }
WASM_EXPORT uint32_t hid_kbd_get_rollover(void) { return g_kbd.rollover; }
WASM_EXPORT uint32_t hid_kbd_has_modifier(uint32_t mask) {
    return ((uint32_t)g_kbd.modifiers & mask) != 0u ? 1u : 0u;
}
WASM_EXPORT uint32_t hid_kbd_has_key(uint32_t usage) {
    uint32_t i;
    if (usage == 0u || g_kbd.rollover) {
        return 0u;
    }
    for (i = 0u; i < HID_KBD_MAX_KEYS; i++) {
        if ((uint32_t)g_kbd.keys[i] == usage) {
            return 1u;
        }
    }
    return 0u;
}

/* ---- 5. Boot Protocol Mouse 3/4-byte report encode/decode ---- */

typedef struct {
    uint8_t buttons;
    int32_t dx;
    int32_t dy;
    int32_t wheel;
    uint8_t has_wheel;
} HidBootMouseState;

static HidBootMouseState g_mouse;

INTERNAL void hid_reset_mouse_state(void) {
    g_mouse.buttons = 0u;
    g_mouse.dx = 0;
    g_mouse.dy = 0;
    g_mouse.wheel = 0;
    g_mouse.has_wheel = 0u;
}

/*
 * Encodes a 3-byte (no wheel) or 4-byte (with wheel) Boot Protocol Mouse
 * report. dx, dy, and wheel are accepted as uint32_t holding signed int8
 * values in low byte to avoid signed char ABI issues.
 * Returns 3 or 4 on success, or negative error code.
 */
WASM_EXPORT int32_t hid_mouse_encode(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t buttons,
    uint32_t dx,
    uint32_t dy,
    uint32_t wheel,
    uint32_t has_wheel
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t needed = has_wheel ? HID_MOUSE_REPORT_LEN_WHEEL : HID_MOUSE_REPORT_LEN_STD;

    if (out == NULL || out_cap < needed) {
        return HID_ERR_BUF_SMALL;
    }

    out[0] = (uint8_t)(buttons & 0xFFu);
    out[1] = (uint8_t)(dx & 0xFFu);
    out[2] = (uint8_t)(dy & 0xFFu);
    if (has_wheel) {
        out[3] = (uint8_t)(wheel & 0xFFu);
    }

    return (int32_t)needed;
}

/*
 * Decodes a 3-byte or 4-byte Boot Protocol Mouse report into g_mouse.
 */
WASM_EXPORT int32_t hid_mouse_decode(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;

    hid_reset_mouse_state();
    if (buf == NULL || len < HID_MOUSE_REPORT_LEN_STD) {
        return HID_ERR_TRUNCATED;
    }

    g_mouse.buttons = buf[0];
    g_mouse.dx = hid_sign_extend((uint32_t)buf[1], 8u);
    g_mouse.dy = hid_sign_extend((uint32_t)buf[2], 8u);
    if (len >= HID_MOUSE_REPORT_LEN_WHEEL) {
        g_mouse.wheel = hid_sign_extend((uint32_t)buf[3], 8u);
        g_mouse.has_wheel = 1u;
    } else {
        g_mouse.wheel = 0;
        g_mouse.has_wheel = 0u;
    }

    return HID_OK;
}

WASM_EXPORT uint32_t hid_mouse_get_buttons(void) { return g_mouse.buttons; }
WASM_EXPORT int32_t  hid_mouse_get_dx(void) { return g_mouse.dx; }
WASM_EXPORT int32_t  hid_mouse_get_dy(void) { return g_mouse.dy; }
WASM_EXPORT int32_t  hid_mouse_get_wheel(void) { return g_mouse.wheel; }
WASM_EXPORT uint32_t hid_mouse_has_wheel(void) { return g_mouse.has_wheel; }

/* ---- 6. Arbitrary HID Report Bitfield Extraction ---- */

static int32_t g_bitfield_val;

/*
 * Extracts a little-endian bitfield (1..32 bits) starting at offset_bits
 * from buf[0..buf_len-1], optionally sign-extending when is_signed != 0.
 * Writes extracted value to g_bitfield_val and returns HID_OK on success.
 */
WASM_EXPORT int32_t hid_bitfield_extract_checked(
    uint32_t ptr,
    uint32_t buf_len,
    uint32_t offset_bits,
    uint32_t size_bits,
    uint32_t is_signed
) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    g_bitfield_val = 0;

    if (buf == NULL || size_bits == 0u || size_bits > 32u) {
        return HID_ERR_INVALID;
    }
    if (buf_len > (0xFFFFFFFFu >> 3)) {
        return HID_ERR_OUT_OF_RANGE;
    }
    uint32_t total_bits = buf_len << 3;
    if (offset_bits > total_bits || size_bits > total_bits - offset_bits) {
        return HID_ERR_TRUNCATED;
    }

    uint32_t result = 0u;
    uint32_t bit = 0u;
    while (bit < size_bits) {
        uint32_t abs_bit = offset_bits + bit;
        uint32_t byte_idx = abs_bit >> 3;
        uint32_t bit_in_byte = abs_bit & 7u;
        uint32_t avail = 8u - bit_in_byte;
        uint32_t take = size_bits - bit;
        if (take > avail) {
            take = avail;
        }
        uint32_t mask = (take == 8u) ? 0xFFu : ((1u << take) - 1u);
        uint32_t chunk = ((uint32_t)buf[byte_idx] >> bit_in_byte) & mask;
        result |= (chunk << bit);
        bit += take;
    }

    if (is_signed) {
        g_bitfield_val = hid_sign_extend(result, size_bits);
    } else {
        g_bitfield_val = (int32_t)result;
    }
    return HID_OK;
}

WASM_EXPORT int32_t hid_bitfield_get_value(void) {
    return g_bitfield_val;
}

/*
 * Convenience wrapper returning the extracted bitfield directly (0 on error).
 */
WASM_EXPORT int32_t hid_extract_bitfield(
    uint32_t ptr,
    uint32_t buf_len,
    uint32_t offset_bits,
    uint32_t size_bits,
    uint32_t is_signed
) {
    if (hid_bitfield_extract_checked(ptr, buf_len, offset_bits, size_bits, is_signed) != HID_OK) {
        return 0;
    }
    return g_bitfield_val;
}
