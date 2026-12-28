/*
 * NT 5.1 (Windows XP SP1) USB Hub Driver (usbhub.sys /
 * drivers/wdm/usb/driver/hub.pnp) hub descriptor, port status/change
 * state machine, power budget tracker, overcurrent helpers, and device
 * descriptor classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/usb/driver/hub.pnp/usbhub.h:
 *       HUB_STATUS_LOCAL_POWER (0x01), HUB_STATUS_OVER_CURRENT (0x02),
 *       PORT_STATUS_CONNECT (0x001), PORT_STATUS_ENABLE (0x002),
 *       PORT_STATUS_SUSPEND (0x004), PORT_STATUS_OVER_CURRENT (0x008),
 *       PORT_STATUS_RESET (0x010), PORT_STATUS_POWER (0x100),
 *       PORT_STATUS_LOW_SPEED (0x200), PORT_STATUS_HIGH_SPEED (0x400),
 *       USBH_MAX_ENUMERATION_ATTEMPTS (3), STATUS_HUB_OR_PORT_LENGTH (4),
 *       HUB_CHARS_POWER_SWITCH_MODE_MASK (0x0003),
 *       HUB_CHARS_POWER_SWITCH_GANGED (0x0000),
 *       HUB_CHARS_POWER_SWITCH_INDIVIDUAL (0x0001),
 *       HUB_CHARS_POWER_SWITCH_NONE (0x0002),
 *       HUB_CHARS_COMPOUND_DEVICE (0x0004),
 *       HUB_CHARS_OVERCURRENT_PROTECTION_MODE_MASK (0x0018),
 *       HUB_CHARS_OVERCURRENT_PROTECTION_MODE_GLOBAL (0x0000),
 *       HUB_CHARS_OVERCURRENT_PROTECTION_MODE_INDIVIDUAL (0x0008),
 *       HUB_CHARS_OVERCURRENT_PROTECTION_MODE_NONE (0x0010),
 *       FEATURE_C_HUB_LOCAL_POWER (0), FEATURE_C_HUB_OVER_CURRENT (1),
 *       FEATURE_PORT_CONNECT..FEATURE_C_PORT_RESET (0..20).
 *   - drivers/wdm/usb/driver/hub.pnp/usbhub.c:
 *       IsBitSet() bitmap helper (lines 1088-1117),
 *       hub overcurrent handling (lines 3062-3097),
 *       bus-powered (500 mA total, 100 mA/port) vs self-powered
 *       (500 mA/port) power budget logic (lines 4877-4902),
 *       USBH_FAILREASON_* mapping (lines 7184-7196).
 *   - public/ddk/inc/wdm/usb100.h:
 *       USB_DEVICE_CLASS_* (0x00..0x09, 0xFF),
 *       USB_DEVICE_DESCRIPTOR (18 bytes),
 *       USB_CONFIGURATION_DESCRIPTOR (MaxPower in 2 mA units),
 *       USB_HUB_DESCRIPTOR (bDescriptorType 0x29, 7 + 2 * ceil((N+1)/8)).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- USB descriptor types (USB 1.1 / 2.0 spec, usb100.h) ---- */

#define USB_DEVICE_DESCRIPTOR_TYPE         0x01U
#define USB_CONFIGURATION_DESCRIPTOR_TYPE  0x02U
#define USB_HUB_DESCRIPTOR_TYPE            0x29U
#define USB_DEVICE_DESCRIPTOR_LENGTH       18U
#define USB_HUB_DESCRIPTOR_FIXED_LEN       7U
#define USB_HUB_MAX_PORTS                  31U
#define USB_HUB_BITMAP_MAX_BYTES           32U
#define STATUS_HUB_OR_PORT_LENGTH          4U

/* ---- Hub status bits (usbhub.h) ---- */

#define HUB_STATUS_LOCAL_POWER             0x0001U
#define HUB_STATUS_OVER_CURRENT            0x0002U

/* ---- Port status bits (usbhub.h + USB 2.0 Ch11) ---- */

#define PORT_STATUS_CONNECT                0x0001U
#define PORT_STATUS_ENABLE                 0x0002U
#define PORT_STATUS_SUSPEND                0x0004U
#define PORT_STATUS_OVER_CURRENT           0x0008U
#define PORT_STATUS_RESET                  0x0010U
#define PORT_STATUS_POWER                  0x0100U
#define PORT_STATUS_LOW_SPEED              0x0200U
#define PORT_STATUS_HIGH_SPEED             0x0400U
#define PORT_STATUS_TEST                   0x0800U
#define PORT_STATUS_INDICATOR              0x1000U

/* Port change bits use the same low bit positions (usbhub.c lines 490-515) */
#define PORT_CHANGE_CONNECT                0x0001U
#define PORT_CHANGE_ENABLE                 0x0002U
#define PORT_CHANGE_SUSPEND                0x0004U
#define PORT_CHANGE_OVER_CURRENT           0x0008U
#define PORT_CHANGE_RESET                  0x0010U

/* ---- Hub characteristics (usbhub.h + USB 2.0 Ch11.23.2.1) ---- */

#define HUB_CHARS_POWER_SWITCH_MODE_MASK              0x0003U
#define HUB_CHARS_POWER_SWITCH_GANGED                 0x0000U
#define HUB_CHARS_POWER_SWITCH_INDIVIDUAL             0x0001U
#define HUB_CHARS_POWER_SWITCH_NONE                   0x0002U
#define HUB_CHARS_COMPOUND_DEVICE                     0x0004U
#define HUB_CHARS_OVERCURRENT_PROTECTION_MODE_MASK    0x0018U
#define HUB_CHARS_OVERCURRENT_PROTECTION_MODE_GLOBAL  0x0000U
#define HUB_CHARS_OVERCURRENT_PROTECTION_MODE_INDIV   0x0008U
#define HUB_CHARS_OVERCURRENT_PROTECTION_MODE_NONE    0x0010U
#define HUB_CHARS_TT_THINK_TIME_MASK                  0x0060U
#define HUB_CHARS_TT_THINK_TIME_SHIFT                 5U
#define HUB_CHARS_PORT_INDICATORS                     0x0080U

/* ---- Hub/Port feature selectors (usbhub.h) ---- */

#define FEATURE_C_HUB_LOCAL_POWER          0U
#define FEATURE_C_HUB_OVER_CURRENT         1U
#define FEATURE_PORT_CONNECT               0U
#define FEATURE_PORT_ENABLE                1U
#define FEATURE_PORT_SUSPEND               2U
#define FEATURE_PORT_OVER_CURRENT          3U
#define FEATURE_PORT_RESET                 4U
#define FEATURE_PORT_POWER                 8U
#define FEATURE_PORT_LOW_SPEED             9U
#define FEATURE_C_PORT_CONNECT             16U
#define FEATURE_C_PORT_ENABLE              17U
#define FEATURE_C_PORT_SUSPEND             18U
#define FEATURE_C_PORT_OVER_CURRENT        19U
#define FEATURE_C_PORT_RESET               20U

/* ---- USB device classes (usb100.h) ---- */

#define USB_DEVICE_CLASS_RESERVED          0x00U
#define USB_DEVICE_CLASS_AUDIO             0x01U
#define USB_DEVICE_CLASS_COMMUNICATIONS    0x02U
#define USB_DEVICE_CLASS_HUMAN_INTERFACE   0x03U
#define USB_DEVICE_CLASS_MONITOR           0x04U
#define USB_DEVICE_CLASS_PHYSICAL_IF       0x05U
#define USB_DEVICE_CLASS_POWER             0x06U
#define USB_DEVICE_CLASS_PRINTER           0x07U
#define USB_DEVICE_CLASS_STORAGE           0x08U
#define USB_DEVICE_CLASS_HUB               0x09U
#define USB_DEVICE_CLASS_VENDOR_SPECIFIC   0xFFU

/* ---- Classified device category codes ---- */

#define USB_CAT_INTERFACE_DEFINED          0U
#define USB_CAT_AUDIO                      1U
#define USB_CAT_COMMUNICATIONS             2U
#define USB_CAT_HID                        3U
#define USB_CAT_HID_KEYBOARD               4U
#define USB_CAT_HID_MOUSE                  5U
#define USB_CAT_MONITOR_OR_POWER           6U
#define USB_CAT_PRINTER                    7U
#define USB_CAT_STORAGE                    8U
#define USB_CAT_HUB_FS                     9U
#define USB_CAT_HUB_HS_SINGLE_TT           10U
#define USB_CAT_HUB_HS_MULTI_TT            11U
#define USB_CAT_OTHER                      0xFEU
#define USB_CAT_VENDOR_SPECIFIC            0xFFU

/* ---- USB speed codes ---- */

#define USB_SPEED_FULL                     0U
#define USB_SPEED_LOW                      1U
#define USB_SPEED_HIGH                     2U

/* ---- Port enumeration state machine ---- */

#define PORT_DISCONNECTED                  0U
#define PORT_CONNECT_DEBOUNCE              1U
#define PORT_RESETTING                     2U
#define PORT_ADDRESSING                    3U
#define PORT_CONFIGURED                    4U
#define PORT_SUSPENDED                     5U
#define PORT_OVERCURRENT                   6U
#define PORT_ERROR                         7U

#define USBH_MAX_ENUMERATION_ATTEMPTS      3U

/* State machine events */
#define EVT_NONE                           0U
#define EVT_CONNECT                        1U
#define EVT_DEBOUNCE_OK                    2U
#define EVT_RESET_DONE                     3U
#define EVT_ADDRESSED                      4U
#define EVT_CONFIGURED                     5U
#define EVT_DISCONNECT                     6U
#define EVT_SUSPEND                        7U
#define EVT_RESUME                         8U
#define EVT_OVERCURRENT                    9U
#define EVT_OVERCURRENT_CLEAR              10U
#define EVT_ERROR                          11U
#define EVT_RESET_REQ                      12U

/* Next-step driver actions */
#define ACT_IDLE                           0U
#define ACT_WAIT_DEBOUNCE_100MS            1U
#define ACT_SET_PORT_RESET                 2U
#define ACT_SET_ADDRESS                    3U
#define ACT_CONFIGURE_DEVICE               4U
#define ACT_RESUME_OR_WAIT                 5U
#define ACT_CLEAR_POWER_NOTIFY_OC          6U
#define ACT_DISABLE_PORT_REPORT_FAIL       7U

/* NT 5.1 hub fail reason codes (usbhub.c lines 7184-7196) */
#define USBH_FAILREASON_NONE               0U
#define USBH_FAILREASON_ENUM_FAILED        1U
#define USBH_FAILREASON_GEN_DEVICE_FAILURE 2U
#define USBH_FAILREASON_PORT_OVERCURRENT   3U
#define USBH_FAILREASON_NOT_ENOUGH_POWER   4U
#define USBH_FAILREASON_HUB_OVERCURRENT    5U

/* Power budget constants (usbhub.c lines 4879-4901) */
#define HUB_BUS_POWERED_TOTAL_MA           500U
#define HUB_BUS_POWERED_PER_PORT_MA        100U
#define HUB_SELF_POWERED_PER_PORT_MA       500U

/* ---- Static state (avoids wasm32 64 KiB stack pressure) ---- */

#define SCRATCH_SIZE 256U

static uint8_t g_scratch[SCRATCH_SIZE];

/* Decoded hub descriptor cache */
static uint8_t g_hub_desc_valid;
static uint8_t g_hub_desc_len;
static uint8_t g_hub_desc_type;
static uint8_t g_hub_num_ports;
static uint16_t g_hub_characteristics;
static uint8_t g_hub_pwr_on_to_pwr_good;
static uint8_t g_hub_control_current;
static uint8_t g_hub_bitmap_bytes;
static uint8_t g_hub_removable[USB_HUB_BITMAP_MAX_BYTES];
static uint8_t g_hub_pwr_ctrl[USB_HUB_BITMAP_MAX_BYTES];

/* Port enumeration state machine table (1-based ports 1..31, slot 0 unused) */
static uint8_t g_port_state[USB_HUB_MAX_PORTS + 1U];
static uint8_t g_port_attempts[USB_HUB_MAX_PORTS + 1U];
static uint8_t g_sm_num_ports;

/* Power budget state */
static uint8_t g_pwr_bus_powered;
static uint8_t g_pwr_num_ports;
static uint32_t g_pwr_max_per_port;
static uint32_t g_pwr_total_budget;
static uint32_t g_pwr_allocated;
static uint16_t g_port_power_ma[USB_HUB_MAX_PORTS + 1U];

/* ---- Internal helpers (no libc / no memcpy / no memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0U;
    }
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static void write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static uint32_t bitmap_bytes_for_ports(uint32_t num_ports) {
    /* USB 2.0 Ch11.23.2.1: bit 0 is reserved, bits 1..N are ports. */
    return (num_ports / 8U) + 1U;
}

static uint32_t is_bit_set_internal(const uint8_t *bitmap, uint32_t port_num) {
    /* Mirrors NT5.1 IsBitSet() in usbhub.c lines 1088-1117. */
    uint32_t byte_off = port_num / 8U;
    uint32_t bit_off = port_num % 8U;
    return ((bitmap[byte_off] & (uint8_t)(1U << bit_off)) != 0U) ? 1U : 0U;
}

/* ---- Scratch buffer exports ---- */

WASM_EXPORT uint32_t usbhub_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t usbhub_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

/* ---- Hub characteristics helpers (usbhub.h) ---- */

WASM_EXPORT uint32_t usbhub_hub_power_switch_mode(uint32_t characteristics) {
    uint32_t mode = characteristics & HUB_CHARS_POWER_SWITCH_MODE_MASK;
    if (mode == HUB_CHARS_POWER_SWITCH_GANGED) {
        return HUB_CHARS_POWER_SWITCH_GANGED;
    }
    if (mode == HUB_CHARS_POWER_SWITCH_INDIVIDUAL) {
        return HUB_CHARS_POWER_SWITCH_INDIVIDUAL;
    }
    /* Both 0b10 and 0b11 mean no power switching per USB 1.1/2.0 spec. */
    return HUB_CHARS_POWER_SWITCH_NONE;
}

WASM_EXPORT uint32_t usbhub_hub_is_compound(uint32_t characteristics) {
    return ((characteristics & HUB_CHARS_COMPOUND_DEVICE) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t usbhub_hub_overcurrent_mode(uint32_t characteristics) {
    uint32_t mode = characteristics & HUB_CHARS_OVERCURRENT_PROTECTION_MODE_MASK;
    if (mode == HUB_CHARS_OVERCURRENT_PROTECTION_MODE_GLOBAL) {
        return HUB_CHARS_OVERCURRENT_PROTECTION_MODE_GLOBAL;
    }
    if (mode == HUB_CHARS_OVERCURRENT_PROTECTION_MODE_INDIV) {
        return HUB_CHARS_OVERCURRENT_PROTECTION_MODE_INDIV;
    }
    return HUB_CHARS_OVERCURRENT_PROTECTION_MODE_NONE;
}

WASM_EXPORT uint32_t usbhub_hub_tt_think_time(uint32_t characteristics) {
    /* Bits 6..5: 00=8, 01=16, 10=24, 11=32 FS bit times. */
    uint32_t bits = (characteristics & HUB_CHARS_TT_THINK_TIME_MASK) >> HUB_CHARS_TT_THINK_TIME_SHIFT;
    return (bits + 1U) * 8U;
}

WASM_EXPORT uint32_t usbhub_hub_is_bit_set(uint32_t bitmap_ptr, uint32_t port_num) {
    const uint8_t *bitmap = (const uint8_t *)(uintptr_t)bitmap_ptr;
    if (bitmap == 0 || port_num > 255U) {
        return 0U;
    }
    return is_bit_set_internal(bitmap, port_num);
}

/* ---- USB_HUB_DESCRIPTOR encode / decode / validate ---- */

WASM_EXPORT uint32_t usbhub_hub_desc_expected_len(uint32_t num_ports) {
    uint32_t bbytes;
    if (num_ports == 0U || num_ports > 255U) {
        return 0U;
    }
    bbytes = bitmap_bytes_for_ports(num_ports);
    return USB_HUB_DESCRIPTOR_FIXED_LEN + (bbytes * 2U);
}

WASM_EXPORT int32_t usbhub_hub_desc_encode(
    uint32_t out_ptr,
    uint32_t max_len,
    uint32_t num_ports,
    uint32_t characteristics,
    uint8_t pwr_on_to_pwr_good,
    uint8_t hub_control_current,
    uint32_t removable_mask,
    uint32_t pwr_ctrl_mask
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t bbytes;
    uint32_t total_len;
    uint32_t i;

    if (out == 0 || num_ports == 0U || num_ports > USB_HUB_MAX_PORTS) {
        return -1;
    }
    bbytes = bitmap_bytes_for_ports(num_ports);
    total_len = USB_HUB_DESCRIPTOR_FIXED_LEN + (bbytes * 2U);
    if (max_len < total_len) {
        return -2;
    }

    out[0] = (uint8_t)total_len;
    out[1] = USB_HUB_DESCRIPTOR_TYPE;
    out[2] = (uint8_t)num_ports;
    write_le16(out + 3, (uint16_t)(characteristics & 0xFFFFU));
    out[5] = pwr_on_to_pwr_good;
    out[6] = hub_control_current;

    for (i = 0; i < bbytes; i++) {
        out[7U + i] = (uint8_t)((removable_mask >> (i * 8U)) & 0xFFU);
        out[7U + bbytes + i] = (uint8_t)((pwr_ctrl_mask >> (i * 8U)) & 0xFFU);
    }

    return (int32_t)total_len;
}

WASM_EXPORT uint32_t usbhub_hub_desc_validate(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t desc_len;
    uint32_t num_ports;
    uint32_t expected_len;

    if (in == 0 || len < 9U) {
        return 0U;
    }
    desc_len = in[0];
    if (in[1] != USB_HUB_DESCRIPTOR_TYPE) {
        return 0U;
    }
    num_ports = in[2];
    if (num_ports == 0U || num_ports > 255U) {
        return 0U;
    }
    expected_len = USB_HUB_DESCRIPTOR_FIXED_LEN + (bitmap_bytes_for_ports(num_ports) * 2U);
    if (desc_len != expected_len || len < desc_len) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT int32_t usbhub_hub_desc_decode(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t bbytes;
    uint32_t i;

    if (!usbhub_hub_desc_validate(in_ptr, len)) {
        g_hub_desc_valid = 0U;
        return -1;
    }

    bbytes = bitmap_bytes_for_ports(in[2]);
    if (bbytes > USB_HUB_BITMAP_MAX_BYTES) {
        g_hub_desc_valid = 0U;
        return -2;
    }

    g_hub_desc_len = in[0];
    g_hub_desc_type = in[1];
    g_hub_num_ports = in[2];
    g_hub_characteristics = read_le16(in + 3);
    g_hub_pwr_on_to_pwr_good = in[5];
    g_hub_control_current = in[6];
    g_hub_bitmap_bytes = (uint8_t)bbytes;

    zero_bytes(g_hub_removable, USB_HUB_BITMAP_MAX_BYTES);
    zero_bytes(g_hub_pwr_ctrl, USB_HUB_BITMAP_MAX_BYTES);
    for (i = 0; i < bbytes; i++) {
        g_hub_removable[i] = in[7U + i];
        g_hub_pwr_ctrl[i] = in[7U + bbytes + i];
    }

    g_hub_desc_valid = 1U;
    return 0;
}

WASM_EXPORT uint32_t usbhub_hub_desc_get_field(uint32_t field_id) {
    if (!g_hub_desc_valid) {
        return 0U;
    }
    switch (field_id) {
        case 0U: return g_hub_desc_len;
        case 1U: return g_hub_desc_type;
        case 2U: return g_hub_num_ports;
        case 3U: return g_hub_characteristics;
        case 4U: return g_hub_pwr_on_to_pwr_good;
        case 5U: return g_hub_control_current;
        case 6U: return usbhub_hub_power_switch_mode(g_hub_characteristics);
        case 7U: return usbhub_hub_is_compound(g_hub_characteristics);
        case 8U: return usbhub_hub_overcurrent_mode(g_hub_characteristics);
        case 9U: return (g_hub_characteristics & HUB_CHARS_TT_THINK_TIME_MASK) >> HUB_CHARS_TT_THINK_TIME_SHIFT;
        case 10U: return usbhub_hub_tt_think_time(g_hub_characteristics);
        case 11U: return (uint32_t)g_hub_pwr_on_to_pwr_good * 2U;
        default: return 0U;
    }
}

WASM_EXPORT uint32_t usbhub_hub_is_port_removable(uint32_t port_num) {
    if (!g_hub_desc_valid || port_num == 0U || port_num > g_hub_num_ports) {
        return 0U;
    }
    /* DeviceRemovable bit=1 means non-removable per USB 1.1/2.0 spec & usbhub.h. */
    return is_bit_set_internal(g_hub_removable, port_num) ? 0U : 1U;
}

WASM_EXPORT uint32_t usbhub_hub_is_port_pwr_ctrl(uint32_t port_num) {
    if (!g_hub_desc_valid || port_num == 0U || port_num > g_hub_num_ports) {
        return 0U;
    }
    return is_bit_set_internal(g_hub_pwr_ctrl, port_num);
}

/* ---- USB_PORT_STATUS_AND_CHANGE encode / decode ---- */

WASM_EXPORT int32_t usbhub_port_status_encode(
    uint32_t out_ptr,
    uint32_t w_port_status,
    uint32_t w_port_change
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == 0) {
        return -1;
    }
    write_le16(out, (uint16_t)(w_port_status & 0xFFFFU));
    write_le16(out + 2, (uint16_t)(w_port_change & 0xFFFFU));
    return (int32_t)STATUS_HUB_OR_PORT_LENGTH;
}

WASM_EXPORT uint32_t usbhub_port_status_decode_status(uint32_t in_ptr) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (in == 0) {
        return 0U;
    }
    return read_le16(in);
}

WASM_EXPORT uint32_t usbhub_port_status_decode_change(uint32_t in_ptr) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (in == 0) {
        return 0U;
    }
    return read_le16(in + 2);
}

WASM_EXPORT uint32_t usbhub_port_status_pack(uint32_t w_port_status, uint32_t w_port_change) {
    return ((w_port_change & 0xFFFFU) << 16) | (w_port_status & 0xFFFFU);
}

WASM_EXPORT uint32_t usbhub_port_speed_from_status(uint32_t w_port_status) {
    /* USB 2.0: bit 9 = LOW_SPEED, bit 10 = HIGH_SPEED, neither = FULL_SPEED. */
    if ((w_port_status & PORT_STATUS_LOW_SPEED) != 0U) {
        return USB_SPEED_LOW;
    }
    if ((w_port_status & PORT_STATUS_HIGH_SPEED) != 0U) {
        return USB_SPEED_HIGH;
    }
    return USB_SPEED_FULL;
}

WASM_EXPORT uint32_t usbhub_port_status_has_change(uint32_t w_port_change) {
    uint32_t mask = PORT_CHANGE_CONNECT | PORT_CHANGE_ENABLE |
                    PORT_CHANGE_SUSPEND | PORT_CHANGE_OVER_CURRENT |
                    PORT_CHANGE_RESET;
    return ((w_port_change & mask) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t usbhub_port_status_is_overcurrent(
    uint32_t w_port_status,
    uint32_t w_port_change
) {
    if ((w_port_status & PORT_STATUS_OVER_CURRENT) != 0U ||
        (w_port_change & PORT_CHANGE_OVER_CURRENT) != 0U) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t usbhub_port_change_to_clear_feature(uint32_t change_bit) {
    switch (change_bit) {
        case PORT_CHANGE_CONNECT:      return FEATURE_C_PORT_CONNECT;
        case PORT_CHANGE_ENABLE:       return FEATURE_C_PORT_ENABLE;
        case PORT_CHANGE_SUSPEND:      return FEATURE_C_PORT_SUSPEND;
        case PORT_CHANGE_OVER_CURRENT: return FEATURE_C_PORT_OVER_CURRENT;
        case PORT_CHANGE_RESET:        return FEATURE_C_PORT_RESET;
        default:                       return 0xFFFFFFFFU;
    }
}

/* ---- Port enumeration state machine ---- */

WASM_EXPORT void usbhub_port_sm_init(uint32_t num_ports) {
    uint32_t i;
    if (num_ports > USB_HUB_MAX_PORTS) {
        num_ports = USB_HUB_MAX_PORTS;
    }
    g_sm_num_ports = (uint8_t)num_ports;
    for (i = 0; i <= USB_HUB_MAX_PORTS; i++) {
        g_port_state[i] = PORT_DISCONNECTED;
        g_port_attempts[i] = 0U;
    }
}

WASM_EXPORT uint32_t usbhub_port_sm_get_state(uint32_t port_num) {
    if (port_num == 0U || port_num > g_sm_num_ports) {
        return PORT_ERROR;
    }
    return g_port_state[port_num];
}

WASM_EXPORT uint32_t usbhub_port_sm_get_attempts(uint32_t port_num) {
    if (port_num == 0U || port_num > g_sm_num_ports) {
        return 0U;
    }
    return g_port_attempts[port_num];
}

WASM_EXPORT uint32_t usbhub_port_sm_next_action(uint32_t state) {
    switch (state) {
        case PORT_DISCONNECTED:     return ACT_IDLE;
        case PORT_CONNECT_DEBOUNCE: return ACT_WAIT_DEBOUNCE_100MS;
        case PORT_RESETTING:        return ACT_SET_PORT_RESET;
        case PORT_ADDRESSING:       return ACT_SET_ADDRESS;
        case PORT_CONFIGURED:       return ACT_CONFIGURE_DEVICE;
        case PORT_SUSPENDED:        return ACT_RESUME_OR_WAIT;
        case PORT_OVERCURRENT:      return ACT_CLEAR_POWER_NOTIFY_OC;
        case PORT_ERROR:            return ACT_DISABLE_PORT_REPORT_FAIL;
        default:                    return ACT_IDLE;
    }
}

WASM_EXPORT uint32_t usbhub_port_sm_step(uint32_t port_num, uint32_t event) {
    uint32_t state;

    if (port_num == 0U || port_num > g_sm_num_ports) {
        return PORT_ERROR;
    }
    state = g_port_state[port_num];

    /* Disconnect and overcurrent preempt normal enumeration states. */
    if (event == EVT_DISCONNECT) {
        g_port_state[port_num] = PORT_DISCONNECTED;
        g_port_attempts[port_num] = 0U;
        return PORT_DISCONNECTED;
    }
    if (event == EVT_OVERCURRENT) {
        g_port_state[port_num] = PORT_OVERCURRENT;
        return PORT_OVERCURRENT;
    }

    switch (state) {
        case PORT_DISCONNECTED:
            if (event == EVT_CONNECT) {
                g_port_attempts[port_num] = 0U;
                state = PORT_CONNECT_DEBOUNCE;
            }
            break;

        case PORT_CONNECT_DEBOUNCE:
            if (event == EVT_DEBOUNCE_OK) {
                g_port_attempts[port_num] = 1U;
                state = PORT_RESETTING;
            } else if (event == EVT_ERROR) {
                state = PORT_ERROR;
            }
            break;

        case PORT_RESETTING:
            if (event == EVT_RESET_DONE) {
                state = PORT_ADDRESSING;
            } else if (event == EVT_ERROR) {
                if (g_port_attempts[port_num] < USBH_MAX_ENUMERATION_ATTEMPTS) {
                    g_port_attempts[port_num]++;
                    state = PORT_RESETTING;
                } else {
                    state = PORT_ERROR;
                }
            }
            break;

        case PORT_ADDRESSING:
            if (event == EVT_ADDRESSED) {
                state = PORT_CONFIGURED;
            } else if (event == EVT_RESET_REQ) {
                state = PORT_RESETTING;
            } else if (event == EVT_ERROR) {
                if (g_port_attempts[port_num] < USBH_MAX_ENUMERATION_ATTEMPTS) {
                    g_port_attempts[port_num]++;
                    state = PORT_RESETTING;
                } else {
                    state = PORT_ERROR;
                }
            }
            break;

        case PORT_CONFIGURED:
            if (event == EVT_SUSPEND) {
                state = PORT_SUSPENDED;
            } else if (event == EVT_RESET_REQ) {
                g_port_attempts[port_num] = 1U;
                state = PORT_RESETTING;
            } else if (event == EVT_ERROR) {
                state = PORT_ERROR;
            }
            break;

        case PORT_SUSPENDED:
            if (event == EVT_RESUME) {
                state = PORT_CONFIGURED;
            } else if (event == EVT_RESET_REQ) {
                g_port_attempts[port_num] = 1U;
                state = PORT_RESETTING;
            } else if (event == EVT_ERROR) {
                state = PORT_ERROR;
            }
            break;

        case PORT_OVERCURRENT:
            if (event == EVT_OVERCURRENT_CLEAR) {
                g_port_attempts[port_num] = 0U;
                state = PORT_DISCONNECTED;
            }
            break;

        case PORT_ERROR:
            if (event == EVT_RESET_REQ) {
                g_port_attempts[port_num] = 1U;
                state = PORT_RESETTING;
            }
            break;

        default:
            state = PORT_ERROR;
            break;
    }

    g_port_state[port_num] = (uint8_t)state;
    return state;
}

WASM_EXPORT uint32_t usbhub_port_sm_apply_status(
    uint32_t port_num,
    uint32_t w_port_status,
    uint32_t w_port_change
) {
    uint32_t state;

    if (port_num == 0U || port_num > g_sm_num_ports) {
        return PORT_ERROR;
    }

    if ((w_port_status & PORT_STATUS_OVER_CURRENT) != 0U) {
        return usbhub_port_sm_step(port_num, EVT_OVERCURRENT);
    }

    state = g_port_state[port_num];
    if (state == PORT_OVERCURRENT && (w_port_change & PORT_CHANGE_OVER_CURRENT) != 0U) {
        return usbhub_port_sm_step(port_num, EVT_OVERCURRENT_CLEAR);
    }

    if ((w_port_status & PORT_STATUS_CONNECT) == 0U) {
        return usbhub_port_sm_step(port_num, EVT_DISCONNECT);
    }

    if ((w_port_change & PORT_CHANGE_CONNECT) != 0U && state == PORT_DISCONNECTED) {
        return usbhub_port_sm_step(port_num, EVT_CONNECT);
    }
    if ((w_port_status & PORT_STATUS_RESET) != 0U) {
        return usbhub_port_sm_step(port_num, EVT_RESET_REQ);
    }
    if ((w_port_change & PORT_CHANGE_RESET) != 0U && state == PORT_RESETTING) {
        if ((w_port_status & PORT_STATUS_ENABLE) != 0U) {
            return usbhub_port_sm_step(port_num, EVT_RESET_DONE);
        }
        return usbhub_port_sm_step(port_num, EVT_ERROR);
    }
    if ((w_port_status & PORT_STATUS_SUSPEND) != 0U && state == PORT_CONFIGURED) {
        return usbhub_port_sm_step(port_num, EVT_SUSPEND);
    }
    if ((w_port_change & PORT_CHANGE_SUSPEND) != 0U &&
        (w_port_status & PORT_STATUS_SUSPEND) == 0U &&
        state == PORT_SUSPENDED) {
        return usbhub_port_sm_step(port_num, EVT_RESUME);
    }

    return state;
}

/* ---- Hub power budget tracker (usbhub.c lines 4877-4902) ---- */

WASM_EXPORT void usbhub_power_init(
    uint32_t bus_powered,
    uint32_t num_ports,
    uint32_t hub_control_current_ma
) {
    uint32_t i;

    if (num_ports > USB_HUB_MAX_PORTS) {
        num_ports = USB_HUB_MAX_PORTS;
    }

    g_pwr_bus_powered = bus_powered ? 1U : 0U;
    g_pwr_num_ports = (uint8_t)num_ports;
    g_pwr_allocated = 0U;

    for (i = 0; i <= USB_HUB_MAX_PORTS; i++) {
        g_port_power_ma[i] = 0U;
    }

    if (g_pwr_bus_powered) {
        g_pwr_max_per_port = HUB_BUS_POWERED_PER_PORT_MA;
        if (hub_control_current_ma >= HUB_BUS_POWERED_TOTAL_MA) {
            g_pwr_total_budget = 0U;
        } else {
            g_pwr_total_budget = HUB_BUS_POWERED_TOTAL_MA - hub_control_current_ma;
        }
    } else {
        g_pwr_max_per_port = HUB_SELF_POWERED_PER_PORT_MA;
        g_pwr_total_budget = num_ports * HUB_SELF_POWERED_PER_PORT_MA;
    }
}

WASM_EXPORT uint32_t usbhub_power_get_max_per_port(void) {
    return g_pwr_max_per_port;
}

WASM_EXPORT uint32_t usbhub_power_get_total_budget(void) {
    return g_pwr_total_budget;
}

WASM_EXPORT uint32_t usbhub_power_get_allocated(void) {
    return g_pwr_allocated;
}

WASM_EXPORT uint32_t usbhub_power_get_remaining(void) {
    if (g_pwr_allocated >= g_pwr_total_budget) {
        return 0U;
    }
    return g_pwr_total_budget - g_pwr_allocated;
}

WASM_EXPORT uint32_t usbhub_power_get_port_ma(uint32_t port_num) {
    if (port_num == 0U || port_num > g_pwr_num_ports) {
        return 0U;
    }
    return g_port_power_ma[port_num];
}

WASM_EXPORT uint32_t usbhub_power_alloc_port(uint32_t port_num, uint32_t req_ma) {
    uint32_t current_ma;
    uint32_t new_total;

    if (port_num == 0U || port_num > g_pwr_num_ports) {
        return 0U;
    }
    if (req_ma > g_pwr_max_per_port) {
        return 0U;
    }

    current_ma = g_port_power_ma[port_num];
    new_total = (g_pwr_allocated - current_ma) + req_ma;
    if (new_total > g_pwr_total_budget) {
        return 0U;
    }

    g_port_power_ma[port_num] = (uint16_t)req_ma;
    g_pwr_allocated = new_total;
    return 1U;
}

WASM_EXPORT uint32_t usbhub_power_free_port(uint32_t port_num) {
    uint32_t freed;
    if (port_num == 0U || port_num > g_pwr_num_ports) {
        return 0U;
    }
    freed = g_port_power_ma[port_num];
    g_port_power_ma[port_num] = 0U;
    if (g_pwr_allocated >= freed) {
        g_pwr_allocated -= freed;
    } else {
        g_pwr_allocated = 0U;
    }
    return freed;
}

WASM_EXPORT uint32_t usbhub_config_max_power_ma(uint8_t max_power_field) {
    /* USB_CONFIGURATION_DESCRIPTOR.MaxPower is encoded in 2 mA units. */
    return (uint32_t)max_power_field * 2U;
}

/* ---- USB device descriptor & class/speed classifier ---- */

WASM_EXPORT uint32_t usbhub_dev_desc_validate(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (in == 0 || len < USB_DEVICE_DESCRIPTOR_LENGTH) {
        return 0U;
    }
    if (in[0] < USB_DEVICE_DESCRIPTOR_LENGTH || in[1] != USB_DEVICE_DESCRIPTOR_TYPE) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t usbhub_dev_desc_get_bcd_usb(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!usbhub_dev_desc_validate(in_ptr, len)) {
        return 0U;
    }
    return read_le16(in + 2);
}

WASM_EXPORT uint32_t usbhub_dev_desc_get_class(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!usbhub_dev_desc_validate(in_ptr, len)) {
        return 0U;
    }
    return in[4];
}

WASM_EXPORT uint32_t usbhub_dev_desc_get_subclass(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!usbhub_dev_desc_validate(in_ptr, len)) {
        return 0U;
    }
    return in[5];
}

WASM_EXPORT uint32_t usbhub_dev_desc_get_protocol(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!usbhub_dev_desc_validate(in_ptr, len)) {
        return 0U;
    }
    return in[6];
}

WASM_EXPORT uint32_t usbhub_dev_desc_get_vid(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!usbhub_dev_desc_validate(in_ptr, len)) {
        return 0U;
    }
    return read_le16(in + 8);
}

WASM_EXPORT uint32_t usbhub_dev_desc_get_pid(uint32_t in_ptr, uint32_t len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!usbhub_dev_desc_validate(in_ptr, len)) {
        return 0U;
    }
    return read_le16(in + 10);
}

WASM_EXPORT uint32_t usbhub_classify_device(
    uint8_t b_device_class,
    uint8_t b_device_subclass,
    uint8_t b_device_protocol
) {
    switch (b_device_class) {
        case USB_DEVICE_CLASS_RESERVED:
            return USB_CAT_INTERFACE_DEFINED;
        case USB_DEVICE_CLASS_AUDIO:
            return USB_CAT_AUDIO;
        case USB_DEVICE_CLASS_COMMUNICATIONS:
            return USB_CAT_COMMUNICATIONS;
        case USB_DEVICE_CLASS_HUMAN_INTERFACE:
            if (b_device_subclass == 1U && b_device_protocol == 1U) {
                return USB_CAT_HID_KEYBOARD;
            }
            if (b_device_subclass == 1U && b_device_protocol == 2U) {
                return USB_CAT_HID_MOUSE;
            }
            return USB_CAT_HID;
        case USB_DEVICE_CLASS_MONITOR:
        case USB_DEVICE_CLASS_PHYSICAL_IF:
        case USB_DEVICE_CLASS_POWER:
            return USB_CAT_MONITOR_OR_POWER;
        case USB_DEVICE_CLASS_PRINTER:
            return USB_CAT_PRINTER;
        case USB_DEVICE_CLASS_STORAGE:
            return USB_CAT_STORAGE;
        case USB_DEVICE_CLASS_HUB:
            if (b_device_protocol == 2U) {
                return USB_CAT_HUB_HS_MULTI_TT;
            }
            if (b_device_protocol == 1U) {
                return USB_CAT_HUB_HS_SINGLE_TT;
            }
            return USB_CAT_HUB_FS;
        case USB_DEVICE_CLASS_VENDOR_SPECIFIC:
            return USB_CAT_VENDOR_SPECIFIC;
        default:
            return USB_CAT_OTHER;
    }
}

WASM_EXPORT uint32_t usbhub_classify_speed(uint32_t w_port_status, uint32_t bcd_usb) {
    /* USB 2.0 devices (bcdUSB >= 0x0200) running without LS bit and with HS bit are HS. */
    if ((w_port_status & PORT_STATUS_LOW_SPEED) != 0U) {
        return USB_SPEED_LOW;
    }
    if ((w_port_status & PORT_STATUS_HIGH_SPEED) != 0U && bcd_usb >= 0x0200U) {
        return USB_SPEED_HIGH;
    }
    return USB_SPEED_FULL;
}

WASM_EXPORT uint32_t usbhub_hub_fail_reason_from_event(uint32_t event_code) {
    switch (event_code) {
        case 1U: return USBH_FAILREASON_ENUM_FAILED;
        case 2U: return USBH_FAILREASON_GEN_DEVICE_FAILURE;
        case 3U: return USBH_FAILREASON_PORT_OVERCURRENT;
        case 4U: return USBH_FAILREASON_NOT_ENOUGH_POWER;
        case 5U: return USBH_FAILREASON_HUB_OVERCURRENT;
        default: return USBH_FAILREASON_NONE;
    }
}
