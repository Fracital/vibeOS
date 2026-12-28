/*
 * NT 5.1 (Windows XP SP1) Keyboard Class Driver (kbdclass.sys) core logic
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/input/kbdclass/kbdclass.h:
 *       DATA_QUEUE_SIZE (100), MAXIMUM_PORTS_SERVICED (10),
 *       ALLOW_OVERFLOW (TRUE), PORT, PORT_WORKING,
 *       DEVICE_EXTENSION (InputData, DataIn, DataOut, InputCount,
 *       IndicatorParameters, SequenceNumber, UnitId, OkayToLogOverflow),
 *       GLOBALS (GrandMaster, AssocClassList, NumAssocClass, Opens,
 *       ConnectOneClassToOnePort, SendOutputToAllPorts, PortsServiced)
 *   - drivers/input/kbdclass/kbdclass.c:
 *       KeyboardClassDeviceControl, KeyboardClassServiceCallback,
 *       KeyboardClassReadCopyData
 *   - public/ddk/inc/ntddkbd.h:
 *       KEYBOARD_INPUT_DATA (12 bytes packed), KEYBOARD_OVERRUN_MAKE_CODE,
 *       KEY_MAKE, KEY_BREAK, KEY_E0, KEY_E1, KEY_TERMSRV_*,
 *       KEYBOARD_INDICATOR_PARAMETERS, KEYBOARD_SCROLL_LOCK_ON,
 *       KEYBOARD_NUM_LOCK_ON, KEYBOARD_CAPS_LOCK_ON, KEYBOARD_KANA_LOCK_ON,
 *       KEYBOARD_SHADOW, KEYBOARD_LED_INJECTED,
 *       KEYBOARD_TYPEMATIC_PARAMETERS, KEYBOARD_UNIT_ID_PARAMETER,
 *       IOCTL_KEYBOARD_*
 *   - public/ddk/inc/devioctl.h:
 *       FILE_DEVICE_KEYBOARD (0x0B), METHOD_BUFFERED (0),
 *       FILE_ANY_ACCESS (0), CTL_CODE
 *   - public/sdk/inc/ntstatus.h:
 *       NTSTATUS values
 *
 * Zero imports, static pools, no memcpy/memset, no 64-bit math, plain ASCII.
 * Exported scalar parameters use uint8_t/uint32_t to avoid signext i8 ABI bugs.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS              0x00000000U
#define STATUS_NO_MORE_ENTRIES      0x8000001AU
#define STATUS_INVALID_PARAMETER    0xC000000DU
#define STATUS_BUFFER_TOO_SMALL     0xC0000023U
#define STATUS_NOT_SUPPORTED        0xC00000BBU
#define STATUS_DATA_OVERRUN         0xC000003CU

/* ---- kbdclass.h constants ---- */

#define DATA_QUEUE_SIZE             100U
#define MAXIMUM_PORTS_SERVICED      10U
#define SCRATCH_BUF_SIZE            256U

/* ---- ntddkbd.h KEYBOARD_INPUT_DATA layout & flags ---- */

#define KEYBOARD_INPUT_DATA_SIZE    12U
#define KEYBOARD_OVERRUN_MAKE_CODE  0xFFU

#define KEY_MAKE                    0x0000U
#define KEY_BREAK                   0x0001U
#define KEY_E0                      0x0002U
#define KEY_E1                      0x0004U
#define KEY_TERMSRV_SET_LED         0x0008U
#define KEY_TERMSRV_SHADOW          0x0010U
#define KEY_TERMSRV_VKPACKET        0x0020U
#define KEY_VALID_FLAGS_MASK        (KEY_BREAK | KEY_E0 | KEY_E1 | \
                                     KEY_TERMSRV_SET_LED | \
                                     KEY_TERMSRV_SHADOW | \
                                     KEY_TERMSRV_VKPACKET)

/* ---- ntddkbd.h KEYBOARD_INDICATOR_PARAMETERS layout & flags ---- */

#define KEYBOARD_INDICATOR_PARAMS_SIZE  4U
#define KEYBOARD_SCROLL_LOCK_ON         0x0001U
#define KEYBOARD_NUM_LOCK_ON            0x0002U
#define KEYBOARD_CAPS_LOCK_ON           0x0004U
#define KEYBOARD_KANA_LOCK_ON           0x0008U
#define KEYBOARD_LED_HW_MASK            (KEYBOARD_SCROLL_LOCK_ON | \
                                         KEYBOARD_NUM_LOCK_ON | \
                                         KEYBOARD_CAPS_LOCK_ON | \
                                         KEYBOARD_KANA_LOCK_ON)
#define KEYBOARD_SHADOW                 0x4000U
#define KEYBOARD_LED_INJECTED           0x8000U
#define KEYBOARD_LED_ALL_MASK           (KEYBOARD_LED_HW_MASK | \
                                         KEYBOARD_SHADOW | \
                                         KEYBOARD_LED_INJECTED)

/* ---- ntddkbd.h KEYBOARD_TYPEMATIC_PARAMETERS layout & bounds ---- */

#define KEYBOARD_TYPEMATIC_PARAMS_SIZE  6U
#define KEYBOARD_UNIT_ID_PARAM_SIZE     2U
#define TYPEMATIC_RATE_MIN              2U
#define TYPEMATIC_RATE_MAX              30U
#define TYPEMATIC_DELAY_MIN_MS          250U
#define TYPEMATIC_DELAY_MAX_MS          1000U
#define TYPEMATIC_RATE_DEFAULT          10U
#define TYPEMATIC_DELAY_DEFAULT_MS      500U

/* ---- devioctl.h / ntddkbd.h IOCTL_KEYBOARD_* definitions ---- */

#define FILE_DEVICE_KEYBOARD        0x0000000BU
#define METHOD_BUFFERED             0U
#define FILE_ANY_ACCESS             0U

#define KBD_CTL_CODE(DeviceType, Function, Method, Access) \
    (((DeviceType) << 16) | ((Access) << 14) | ((Function) << 2) | (Method))

#define IOCTL_KEYBOARD_QUERY_ATTRIBUTES \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0000U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_SET_TYPEMATIC \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0001U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_SET_INDICATORS \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0002U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_QUERY_TYPEMATIC \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0008U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_QUERY_INDICATORS \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0010U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_QUERY_INDICATOR_TRANSLATION \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0020U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_INSERT_DATA \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0040U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_QUERY_IME_STATUS \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0400U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_KEYBOARD_SET_IME_STATUS \
    KBD_CTL_CODE(FILE_DEVICE_KEYBOARD, 0x0401U, METHOD_BUFFERED, FILE_ANY_ACCESS)

/* Classifier return codes for kbdclass_ioctl_classify */
#define KBD_IOCTL_UNKNOWN                     0U
#define KBD_IOCTL_QUERY_ATTRIBUTES            1U
#define KBD_IOCTL_SET_TYPEMATIC               2U
#define KBD_IOCTL_SET_INDICATORS              3U
#define KBD_IOCTL_QUERY_TYPEMATIC             4U
#define KBD_IOCTL_QUERY_INDICATORS            5U
#define KBD_IOCTL_QUERY_INDICATOR_TRANSLATION 6U
#define KBD_IOCTL_INSERT_DATA                 7U
#define KBD_IOCTL_QUERY_IME_STATUS            8U
#define KBD_IOCTL_SET_IME_STATUS              9U

/* ---- Internal static structs ---- */

typedef struct {
    uint16_t unit_id;
    uint16_t make_code;
    uint16_t flags;
    uint16_t reserved;
    uint32_t extra_information;
} kbd_packet_t;

typedef struct {
    uint32_t port_id;
    uint8_t  enabled;
    uint8_t  is_free;
} kbd_port_entry_t;

/* ---- Static state (zero stack pressure) ---- */

static uint8_t g_scratch[SCRATCH_BUF_SIZE];

/* Circular input packet queue modeling DEVICE_EXTENSION */
static kbd_packet_t g_input_data[DATA_QUEUE_SIZE];
static uint32_t g_data_queue_size = DATA_QUEUE_SIZE;
static uint32_t g_data_in = 0U;
static uint32_t g_data_out = 0U;
static uint32_t g_input_count = 0U;
static uint32_t g_overflow_count = 0U;
static uint32_t g_sequence_number = 0U;
static uint8_t  g_okay_to_log_overflow = 1U;

/* Indicator (LED) state modeling DEVICE_EXTENSION.IndicatorParameters */
static uint16_t g_indicator_unit_id = 0U;
static uint16_t g_indicator_led_flags = 0U;

/* Typematic state modeling KEYBOARD_TYPEMATIC_PARAMETERS */
static uint16_t g_typematic_unit_id = 0U;
static uint16_t g_typematic_rate = TYPEMATIC_RATE_DEFAULT;
static uint16_t g_typematic_delay = TYPEMATIC_DELAY_DEFAULT_MS;

/* Association list modeling GLOBALS.GrandMaster / AssocClassList */
static kbd_port_entry_t g_assoc_ports[MAXIMUM_PORTS_SERVICED];
static uint32_t g_num_assoc_class = 0U;
static uint32_t g_connect_one_to_one = 0U;
static uint32_t g_send_output_to_all = 0U;
static uint32_t g_grandmaster_opens = 0U;
static uint8_t  g_ports_initialized = 0U;

/* ---- Little-endian byte helpers (no unaligned casts or builtins) ---- */

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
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

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void init_ports_if_needed(void) {
    uint32_t i;
    if (g_ports_initialized != 0U) {
        return;
    }
    for (i = 0U; i < MAXIMUM_PORTS_SERVICED; i++) {
        g_assoc_ports[i].port_id = 0U;
        g_assoc_ports[i].enabled = 0U;
        g_assoc_ports[i].is_free = 1U;
    }
    g_ports_initialized = 1U;
}

/* ---- Scratch & metadata exports ---- */

WASM_EXPORT uint32_t kbdclass_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t kbdclass_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT uint32_t kbdclass_packet_size(void) {
    return KEYBOARD_INPUT_DATA_SIZE;
}

WASM_EXPORT uint32_t kbdclass_default_queue_size(void) {
    return DATA_QUEUE_SIZE;
}

/* ---- KEYBOARD_INPUT_DATA (12-byte packed) codec & helpers ---- */

WASM_EXPORT uint32_t kbdclass_encode_input_data(
    uint32_t out_ptr,
    uint32_t unit_id,
    uint32_t make_code,
    uint32_t flags,
    uint32_t reserved,
    uint32_t extra_info
) {
    uint8_t *out;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_u16_le(out + 0U, (uint16_t)(unit_id & 0xFFFFU));
    write_u16_le(out + 2U, (uint16_t)(make_code & 0xFFFFU));
    write_u16_le(out + 4U, (uint16_t)(flags & 0xFFFFU));
    write_u16_le(out + 6U, (uint16_t)(reserved & 0xFFFFU));
    write_u32_le(out + 8U, extra_info);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_decode_input_data(
    uint32_t in_ptr,
    uint32_t field_index
) {
    const uint8_t *in;
    if (in_ptr == 0U) {
        return 0U;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    switch (field_index) {
        case 0U: return (uint32_t)read_u16_le(in + 0U); /* UnitId */
        case 1U: return (uint32_t)read_u16_le(in + 2U); /* MakeCode */
        case 2U: return (uint32_t)read_u16_le(in + 4U); /* Flags */
        case 3U: return (uint32_t)read_u16_le(in + 6U); /* Reserved */
        case 4U: return read_u32_le(in + 8U);           /* ExtraInformation */
        default: return 0U;
    }
}

WASM_EXPORT uint32_t kbdclass_is_break_code(uint32_t flags) {
    return ((flags & KEY_BREAK) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t kbdclass_is_extended_code(uint32_t flags) {
    return ((flags & (KEY_E0 | KEY_E1)) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t kbdclass_is_overrun_packet(uint32_t make_code) {
    return ((make_code & 0xFFFFU) == KEYBOARD_OVERRUN_MAKE_CODE) ? 1U : 0U;
}

WASM_EXPORT uint32_t kbdclass_validate_input_flags(uint32_t flags) {
    return ((flags & ~KEY_VALID_FLAGS_MASK) == 0U) ? 1U : 0U;
}

/* ---- Circular keyboard input packet queue (InputData/DataIn/DataOut) ---- */

WASM_EXPORT void kbdclass_queue_flush(void) {
    uint32_t i;
    for (i = 0U; i < g_data_queue_size; i++) {
        g_input_data[i].unit_id = 0U;
        g_input_data[i].make_code = 0U;
        g_input_data[i].flags = 0U;
        g_input_data[i].reserved = 0U;
        g_input_data[i].extra_information = 0U;
    }
    g_data_in = 0U;
    g_data_out = 0U;
    g_input_count = 0U;
    g_okay_to_log_overflow = 1U;
}

WASM_EXPORT uint32_t kbdclass_queue_init(uint32_t max_packets) {
    uint32_t cap = (max_packets == 0U) ? DATA_QUEUE_SIZE : max_packets;
    if (cap > DATA_QUEUE_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    g_data_queue_size = cap;
    g_overflow_count = 0U;
    g_sequence_number = 0U;
    kbdclass_queue_flush();
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_queue_count(void) {
    return g_input_count;
}

WASM_EXPORT uint32_t kbdclass_queue_capacity(void) {
    return g_data_queue_size;
}

WASM_EXPORT uint32_t kbdclass_queue_data_in_index(void) {
    return g_data_in;
}

WASM_EXPORT uint32_t kbdclass_queue_data_out_index(void) {
    return g_data_out;
}

WASM_EXPORT uint32_t kbdclass_queue_overflow_count(void) {
    return g_overflow_count;
}

WASM_EXPORT uint32_t kbdclass_queue_okay_to_log_overflow(void) {
    return (uint32_t)g_okay_to_log_overflow;
}

WASM_EXPORT uint32_t kbdclass_queue_sequence_number(void) {
    return g_sequence_number;
}

WASM_EXPORT uint32_t kbdclass_queue_push(
    uint32_t unit_id,
    uint32_t make_code,
    uint32_t flags,
    uint32_t reserved,
    uint32_t extra_info
) {
    kbd_packet_t *slot;
    if (g_input_count >= g_data_queue_size) {
        /*
         * Drop incoming packet when queue is full and track overrun state,
         * matching the !ALLOW_OVERFLOW drop branch in KeyboardClassServiceCallback.
         */
        g_overflow_count++;
        if (g_okay_to_log_overflow != 0U) {
            g_okay_to_log_overflow = 0U;
        }
        return STATUS_DATA_OVERRUN;
    }
    slot = &g_input_data[g_data_in];
    slot->unit_id = (uint16_t)(unit_id & 0xFFFFU);
    slot->make_code = (uint16_t)(make_code & 0xFFFFU);
    slot->flags = (uint16_t)(flags & 0xFFFFU);
    slot->reserved = (uint16_t)(reserved & 0xFFFFU);
    slot->extra_information = extra_info;

    g_data_in++;
    if (g_data_in >= g_data_queue_size) {
        g_data_in = 0U;
    }
    g_input_count++;
    g_sequence_number++;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_queue_push_raw(uint32_t packet_ptr) {
    const uint8_t *p;
    if (packet_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    p = (const uint8_t *)(uintptr_t)packet_ptr;
    return kbdclass_queue_push(
        (uint32_t)read_u16_le(p + 0U),
        (uint32_t)read_u16_le(p + 2U),
        (uint32_t)read_u16_le(p + 4U),
        (uint32_t)read_u16_le(p + 6U),
        read_u32_le(p + 8U)
    );
}

/*
 * Models KeyboardClassServiceCallback packet ingestion.
 * Returns the number of packets accepted into the ring buffer.
 */
WASM_EXPORT uint32_t kbdclass_queue_service_callback(
    uint32_t start_ptr,
    uint32_t count
) {
    uint32_t consumed = 0U;
    uint32_t i;
    if (start_ptr == 0U || count == 0U) {
        return 0U;
    }
    for (i = 0U; i < count; i++) {
        uint32_t status = kbdclass_queue_push_raw(
            start_ptr + (i * KEYBOARD_INPUT_DATA_SIZE)
        );
        if (status != STATUS_SUCCESS) {
            /* Remaining packets count as dropped on overrun. */
            if (i + 1U < count) {
                g_overflow_count += (count - i - 1U);
            }
            break;
        }
        consumed++;
    }
    return consumed;
}

WASM_EXPORT uint32_t kbdclass_queue_pop(uint32_t out_ptr) {
    const kbd_packet_t *slot;
    uint8_t *out;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_input_count == 0U) {
        return STATUS_NO_MORE_ENTRIES;
    }
    slot = &g_input_data[g_data_out];
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_u16_le(out + 0U, slot->unit_id);
    write_u16_le(out + 2U, slot->make_code);
    write_u16_le(out + 4U, slot->flags);
    write_u16_le(out + 6U, slot->reserved);
    write_u32_le(out + 8U, slot->extra_information);

    g_data_out++;
    if (g_data_out >= g_data_queue_size) {
        g_data_out = 0U;
    }
    g_input_count--;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_queue_peek(uint32_t index, uint32_t out_ptr) {
    uint32_t pos;
    const kbd_packet_t *slot;
    uint8_t *out;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (index >= g_input_count) {
        return STATUS_NO_MORE_ENTRIES;
    }
    pos = g_data_out + index;
    if (pos >= g_data_queue_size) {
        pos -= g_data_queue_size;
    }
    slot = &g_input_data[pos];
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_u16_le(out + 0U, slot->unit_id);
    write_u16_le(out + 2U, slot->make_code);
    write_u16_le(out + 4U, slot->flags);
    write_u16_le(out + 6U, slot->reserved);
    write_u32_le(out + 8U, slot->extra_information);
    return STATUS_SUCCESS;
}

/* ---- KEYBOARD_INDICATOR_PARAMETERS helpers ---- */

WASM_EXPORT uint32_t kbdclass_led_validate(
    uint32_t led_flags,
    uint32_t allow_ts_flags
) {
    uint32_t mask = (allow_ts_flags != 0U) ? KEYBOARD_LED_ALL_MASK : KEYBOARD_LED_HW_MASK;
    return ((led_flags & ~mask) == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t kbdclass_led_set(uint32_t unit_id, uint32_t led_flags) {
    if (kbdclass_led_validate(led_flags, 1U) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_indicator_unit_id = (uint16_t)(unit_id & 0xFFFFU);
    g_indicator_led_flags = (uint16_t)(led_flags & 0xFFFFU);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_led_get(void) {
    return (uint32_t)g_indicator_led_flags;
}

WASM_EXPORT uint32_t kbdclass_led_get_unit_id(void) {
    return (uint32_t)g_indicator_unit_id;
}

WASM_EXPORT uint32_t kbdclass_led_toggle(uint32_t mask) {
    uint32_t hw = mask & KEYBOARD_LED_HW_MASK;
    g_indicator_led_flags = (uint16_t)(((uint32_t)g_indicator_led_flags) ^ hw);
    return (uint32_t)g_indicator_led_flags;
}

WASM_EXPORT uint32_t kbdclass_led_encode(
    uint32_t out_ptr,
    uint32_t unit_id,
    uint32_t led_flags
) {
    uint8_t *out;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (kbdclass_led_validate(led_flags, 1U) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_u16_le(out + 0U, (uint16_t)(unit_id & 0xFFFFU));
    write_u16_le(out + 2U, (uint16_t)(led_flags & 0xFFFFU));
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_led_decode(
    uint32_t in_ptr,
    uint32_t field_index
) {
    const uint8_t *in;
    if (in_ptr == 0U) {
        return 0U;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    if (field_index == 0U) {
        return (uint32_t)read_u16_le(in + 0U);
    }
    if (field_index == 1U) {
        return (uint32_t)read_u16_le(in + 2U);
    }
    return 0U;
}

/* ---- KEYBOARD_TYPEMATIC_PARAMETERS helpers ---- */

WASM_EXPORT uint32_t kbdclass_typematic_validate(
    uint32_t rate,
    uint32_t delay_ms
) {
    if (rate < TYPEMATIC_RATE_MIN || rate > TYPEMATIC_RATE_MAX) {
        return 0U;
    }
    if (delay_ms < TYPEMATIC_DELAY_MIN_MS || delay_ms > TYPEMATIC_DELAY_MAX_MS) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t kbdclass_typematic_clamp_rate(uint32_t rate) {
    if (rate < TYPEMATIC_RATE_MIN) {
        return TYPEMATIC_RATE_MIN;
    }
    if (rate > TYPEMATIC_RATE_MAX) {
        return TYPEMATIC_RATE_MAX;
    }
    return rate;
}

WASM_EXPORT uint32_t kbdclass_typematic_clamp_delay(uint32_t delay_ms) {
    if (delay_ms < TYPEMATIC_DELAY_MIN_MS) {
        return TYPEMATIC_DELAY_MIN_MS;
    }
    if (delay_ms > TYPEMATIC_DELAY_MAX_MS) {
        return TYPEMATIC_DELAY_MAX_MS;
    }
    return delay_ms;
}

WASM_EXPORT uint32_t kbdclass_typematic_set(
    uint32_t unit_id,
    uint32_t rate,
    uint32_t delay_ms,
    uint32_t clamp
) {
    uint32_t r = rate;
    uint32_t d = delay_ms;
    if (clamp != 0U) {
        r = kbdclass_typematic_clamp_rate(r);
        d = kbdclass_typematic_clamp_delay(d);
    } else if (kbdclass_typematic_validate(r, d) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_typematic_unit_id = (uint16_t)(unit_id & 0xFFFFU);
    g_typematic_rate = (uint16_t)r;
    g_typematic_delay = (uint16_t)d;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_typematic_get_unit_id(void) {
    return (uint32_t)g_typematic_unit_id;
}

WASM_EXPORT uint32_t kbdclass_typematic_get_rate(void) {
    return (uint32_t)g_typematic_rate;
}

WASM_EXPORT uint32_t kbdclass_typematic_get_delay(void) {
    return (uint32_t)g_typematic_delay;
}

WASM_EXPORT uint32_t kbdclass_typematic_encode(
    uint32_t out_ptr,
    uint32_t unit_id,
    uint32_t rate,
    uint32_t delay_ms
) {
    uint8_t *out;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (kbdclass_typematic_validate(rate, delay_ms) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_u16_le(out + 0U, (uint16_t)(unit_id & 0xFFFFU));
    write_u16_le(out + 2U, (uint16_t)(rate & 0xFFFFU));
    write_u16_le(out + 4U, (uint16_t)(delay_ms & 0xFFFFU));
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_typematic_decode(
    uint32_t in_ptr,
    uint32_t field_index
) {
    const uint8_t *in;
    if (in_ptr == 0U) {
        return 0U;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    switch (field_index) {
        case 0U: return (uint32_t)read_u16_le(in + 0U);
        case 1U: return (uint32_t)read_u16_le(in + 2U);
        case 2U: return (uint32_t)read_u16_le(in + 4U);
        default: return 0U;
    }
}

/* ---- IOCTL_KEYBOARD_* classifier & GrandMaster/port association ---- */

WASM_EXPORT uint32_t kbdclass_ioctl_classify(uint32_t ioctl_code) {
    switch (ioctl_code) {
        case IOCTL_KEYBOARD_QUERY_ATTRIBUTES:            return KBD_IOCTL_QUERY_ATTRIBUTES;
        case IOCTL_KEYBOARD_SET_TYPEMATIC:               return KBD_IOCTL_SET_TYPEMATIC;
        case IOCTL_KEYBOARD_SET_INDICATORS:              return KBD_IOCTL_SET_INDICATORS;
        case IOCTL_KEYBOARD_QUERY_TYPEMATIC:             return KBD_IOCTL_QUERY_TYPEMATIC;
        case IOCTL_KEYBOARD_QUERY_INDICATORS:            return KBD_IOCTL_QUERY_INDICATORS;
        case IOCTL_KEYBOARD_QUERY_INDICATOR_TRANSLATION: return KBD_IOCTL_QUERY_INDICATOR_TRANSLATION;
        case IOCTL_KEYBOARD_INSERT_DATA:                 return KBD_IOCTL_INSERT_DATA;
        case IOCTL_KEYBOARD_QUERY_IME_STATUS:            return KBD_IOCTL_QUERY_IME_STATUS;
        case IOCTL_KEYBOARD_SET_IME_STATUS:              return KBD_IOCTL_SET_IME_STATUS;
        default:                                         return KBD_IOCTL_UNKNOWN;
    }
}

WASM_EXPORT uint32_t kbdclass_ioctl_is_output(uint32_t ioctl_code) {
    switch (ioctl_code) {
        case IOCTL_KEYBOARD_SET_INDICATORS:
        case IOCTL_KEYBOARD_SET_TYPEMATIC:
        case IOCTL_KEYBOARD_SET_IME_STATUS:
            return 1U;
        default:
            return 0U;
    }
}

WASM_EXPORT uint32_t kbdclass_ioctl_min_in_len(uint32_t ioctl_code) {
    switch (ioctl_code) {
        case IOCTL_KEYBOARD_SET_INDICATORS:
            return KEYBOARD_INDICATOR_PARAMS_SIZE;
        case IOCTL_KEYBOARD_SET_TYPEMATIC:
            return KEYBOARD_TYPEMATIC_PARAMS_SIZE;
        case IOCTL_KEYBOARD_QUERY_ATTRIBUTES:
        case IOCTL_KEYBOARD_QUERY_INDICATOR_TRANSLATION:
        case IOCTL_KEYBOARD_QUERY_INDICATORS:
        case IOCTL_KEYBOARD_QUERY_TYPEMATIC:
        case IOCTL_KEYBOARD_QUERY_IME_STATUS:
        case IOCTL_KEYBOARD_SET_IME_STATUS:
            return KEYBOARD_UNIT_ID_PARAM_SIZE;
        case IOCTL_KEYBOARD_INSERT_DATA:
            return KEYBOARD_INPUT_DATA_SIZE;
        default:
            return 0U;
    }
}

WASM_EXPORT void kbdclass_ports_reset(
    uint32_t connect_one_to_one,
    uint32_t send_output_to_all
) {
    uint32_t i;
    zero_bytes((uint8_t *)&g_assoc_ports[0], (uint32_t)sizeof(g_assoc_ports));
    for (i = 0U; i < MAXIMUM_PORTS_SERVICED; i++) {
        g_assoc_ports[i].is_free = 1U;
    }
    g_ports_initialized = 1U;
    g_num_assoc_class = 0U;
    g_connect_one_to_one = (connect_one_to_one != 0U) ? 1U : 0U;
    g_send_output_to_all = (send_output_to_all != 0U) ? 1U : 0U;
    g_grandmaster_opens = 0U;
}

WASM_EXPORT uint32_t kbdclass_port_attach(uint32_t port_id, uint32_t enabled) {
    uint32_t i;
    init_ports_if_needed();
    for (i = 0U; i < MAXIMUM_PORTS_SERVICED; i++) {
        if (g_assoc_ports[i].is_free != 0U) {
            g_assoc_ports[i].port_id = port_id;
            g_assoc_ports[i].enabled = (enabled != 0U) ? 1U : 0U;
            g_assoc_ports[i].is_free = 0U;
            g_num_assoc_class++;
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t kbdclass_port_detach(uint32_t unit_id) {
    init_ports_if_needed();
    if (unit_id >= MAXIMUM_PORTS_SERVICED) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_assoc_ports[unit_id].is_free != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_assoc_ports[unit_id].port_id = 0U;
    g_assoc_ports[unit_id].enabled = 0U;
    g_assoc_ports[unit_id].is_free = 1U;
    if (g_num_assoc_class > 0U) {
        g_num_assoc_class--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t kbdclass_port_set_enabled(
    uint32_t unit_id,
    uint32_t enabled
) {
    init_ports_if_needed();
    if (unit_id >= MAXIMUM_PORTS_SERVICED || g_assoc_ports[unit_id].is_free != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_assoc_ports[unit_id].enabled = (enabled != 0U) ? 1U : 0U;
    return STATUS_SUCCESS;
}

/* Mirrors PORT_WORKING(port) macro in kbdclass.h */
WASM_EXPORT uint32_t kbdclass_port_is_working(uint32_t unit_id) {
    init_ports_if_needed();
    if (unit_id >= MAXIMUM_PORTS_SERVICED) {
        return 0U;
    }
    return (g_assoc_ports[unit_id].enabled != 0U &&
            g_assoc_ports[unit_id].is_free == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t kbdclass_port_count(void) {
    return g_num_assoc_class;
}

WASM_EXPORT uint32_t kbdclass_grandmaster_active(void) {
    return (g_connect_one_to_one == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t kbdclass_send_output_to_all(void) {
    return g_send_output_to_all;
}

WASM_EXPORT uint32_t kbdclass_grandmaster_open(void) {
    g_grandmaster_opens++;
    return g_grandmaster_opens;
}

WASM_EXPORT uint32_t kbdclass_grandmaster_close(void) {
    if (g_grandmaster_opens > 0U) {
        g_grandmaster_opens--;
    }
    return g_grandmaster_opens;
}

WASM_EXPORT uint32_t kbdclass_grandmaster_opens(void) {
    return g_grandmaster_opens;
}

/*
 * Validates an IOCTL_KEYBOARD_* request following KeyboardClassDeviceControl
 * in drivers/input/kbdclass/kbdclass.c (buffer length and GrandMaster unitId).
 */
WASM_EXPORT uint32_t kbdclass_dispatch_ioctl(
    uint32_t ioctl_code,
    uint32_t unit_id,
    uint32_t in_len
) {
    uint32_t kind = kbdclass_ioctl_classify(ioctl_code);
    init_ports_if_needed();
    if (kind == KBD_IOCTL_UNKNOWN) {
        return STATUS_NOT_SUPPORTED;
    }
    if (kind == KBD_IOCTL_SET_INDICATORS && in_len < KEYBOARD_INDICATOR_PARAMS_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (kind == KBD_IOCTL_INSERT_DATA) {
        if (in_len < KEYBOARD_INPUT_DATA_SIZE) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        return STATUS_SUCCESS;
    }
    if (in_len != 0U && in_len < KEYBOARD_UNIT_ID_PARAM_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (g_connect_one_to_one == 0U) {
        if (unit_id >= g_num_assoc_class) {
            return STATUS_INVALID_PARAMETER;
        }
    }
    return STATUS_SUCCESS;
}
