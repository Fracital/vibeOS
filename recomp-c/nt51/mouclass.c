/*
 * NT 5.1 (Windows XP SP1) Mouse Class Driver (mouclass.sys) core helpers
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/input/mouclass/mouclass.h:
 *       DATA_QUEUE_SIZE (100), ALLOW_OVERFLOW, DEVICE_EXTENSION ring fields
 *   - drivers/input/mouclass/mouclass.c:
 *       MouseClassDeviceControl, MouseClassFlush, MouseClassReadCopyData,
 *       MouseClassServiceCallback (user presence check and circular wrap)
 *   - public/ddk/inc/ntddmou.h:
 *       MOUSE_INPUT_DATA (24 bytes), MOUSE_ATTRIBUTES,
 *       IOCTL_MOUSE_QUERY_ATTRIBUTES, IOCTL_MOUSE_INSERT_DATA,
 *       MOUSE_LEFT/RIGHT/MIDDLE/4/5_BUTTON_DOWN/UP, MOUSE_WHEEL,
 *       MOUSE_MOVE_RELATIVE/ABSOLUTE, MOUSE_VIRTUAL_DESKTOP,
 *       MOUSE_ATTRIBUTES_CHANGED, MOUSE_TERMSRV_SRC_SHADOW,
 *       MOUSE_*_HARDWARE identifiers
 *   - public/ddk/inc/kbdmou.h:
 *       IOCTL_INTERNAL_MOUSE_CONNECT, IOCTL_INTERNAL_MOUSE_DISCONNECT,
 *       IOCTL_INTERNAL_MOUSE_ENABLE, IOCTL_INTERNAL_MOUSE_DISABLE
 *   - public/ddk/inc/ntddk.h:
 *       FILE_DEVICE_MOUSE (0x0000000f)
 *
 * No external host imports, no libc, no heap, no 64-bit multiplies.
 * Plain ASCII only.
 */

#include <stdint.h>

#define MOU_EXPORT __attribute__((visibility("default")))

/* drivers/input/mouclass/mouclass.h */
#define MOU_DATA_QUEUE_SIZE 100u
#define MOU_PACKET_SIZE     24u
#define MOU_ATTR_SIZE       12u
#define MOU_SCRATCH_SIZE    4096u

/* public/ddk/inc/ntddk.h */
#define FILE_DEVICE_MOUSE   0x0000000Fu

/* CTL_CODE(DeviceType, Function, Method, Access) */
#define MOU_CTL_CODE(dev, fn, method, access) \
    (((dev) << 16) | ((access) << 14) | ((fn) << 2) | (method))

/* public/ddk/inc/ntddmou.h */
#define IOCTL_MOUSE_QUERY_ATTRIBUTES    MOU_CTL_CODE(FILE_DEVICE_MOUSE, 0x0000u, 0u, 0u)
#define IOCTL_MOUSE_INSERT_DATA         MOU_CTL_CODE(FILE_DEVICE_MOUSE, 0x0001u, 0u, 0u)

/* public/ddk/inc/kbdmou.h */
#define IOCTL_INTERNAL_MOUSE_CONNECT    MOU_CTL_CODE(FILE_DEVICE_MOUSE, 0x0080u, 3u, 0u)
#define IOCTL_INTERNAL_MOUSE_DISCONNECT MOU_CTL_CODE(FILE_DEVICE_MOUSE, 0x0100u, 3u, 0u)
#define IOCTL_INTERNAL_MOUSE_ENABLE     MOU_CTL_CODE(FILE_DEVICE_MOUSE, 0x0200u, 3u, 0u)
#define IOCTL_INTERNAL_MOUSE_DISABLE    MOU_CTL_CODE(FILE_DEVICE_MOUSE, 0x0400u, 3u, 0u)

/* IOCTL classifier return values */
#define MOU_IOCTL_UNKNOWN               0u
#define MOU_IOCTL_QUERY_ATTRIBUTES      1u
#define MOU_IOCTL_INSERT_DATA           2u
#define MOU_IOCTL_INTERNAL_CONNECT      3u
#define MOU_IOCTL_INTERNAL_DISCONNECT   4u
#define MOU_IOCTL_INTERNAL_ENABLE       5u
#define MOU_IOCTL_INTERNAL_DISABLE      6u
#define MOU_IOCTL_OTHER_MOUSE           7u

/* MOUSE_INPUT_DATA.Flags (ntddmou.h) */
#define MOUSE_MOVE_RELATIVE             0x0000u
#define MOUSE_MOVE_ABSOLUTE             0x0001u
#define MOUSE_VIRTUAL_DESKTOP           0x0002u
#define MOUSE_ATTRIBUTES_CHANGED        0x0004u
#define MOUSE_TERMSRV_SRC_SHADOW        0x0100u

/* MOUSE_INPUT_DATA.ButtonFlags (ntddmou.h) */
#define MOUSE_LEFT_BUTTON_DOWN          0x0001u
#define MOUSE_LEFT_BUTTON_UP            0x0002u
#define MOUSE_RIGHT_BUTTON_DOWN         0x0004u
#define MOUSE_RIGHT_BUTTON_UP           0x0008u
#define MOUSE_MIDDLE_BUTTON_DOWN        0x0010u
#define MOUSE_MIDDLE_BUTTON_UP          0x0020u
#define MOUSE_BUTTON_4_DOWN             0x0040u
#define MOUSE_BUTTON_4_UP               0x0080u
#define MOUSE_BUTTON_5_DOWN             0x0100u
#define MOUSE_BUTTON_5_UP               0x0200u
#define MOUSE_WHEEL                     0x0400u
#define MOUSE_KNOWN_BUTTON_FLAGS        0x07FFu

/* Button transition diagnostic flags returned by mou_buttons_decode */
#define MOU_BTN_WARN_MISMATCH           0x0100u
#define MOU_BTN_WARN_CONFLICT           0x0200u
#define MOU_BTN_INFO_WHEEL              0x0400u
#define MOU_BTN_WARN_UNKNOWN_FLAG       0x0800u

/* MOUSE_ATTRIBUTES.MouseIdentifier values (ntddmou.h) */
#define MOUSE_INPORT_HARDWARE           0x0001u
#define MOUSE_I8042_HARDWARE            0x0002u
#define MOUSE_SERIAL_HARDWARE           0x0004u
#define BALLPOINT_I8042_HARDWARE        0x0008u
#define BALLPOINT_SERIAL_HARDWARE       0x0010u
#define WHEELMOUSE_I8042_HARDWARE       0x0020u
#define WHEELMOUSE_SERIAL_HARDWARE      0x0040u
#define MOUSE_HID_HARDWARE              0x0080u
#define WHEELMOUSE_HID_HARDWARE         0x0100u

/* Validation error bitmask returned by mou_validate_attributes */
#define MOU_ATTR_ERR_ID                 0x01u
#define MOU_ATTR_ERR_BUTTONS            0x02u
#define MOU_ATTR_ERR_SAMPLE_RATE        0x04u
#define MOU_ATTR_ERR_QUEUE_LEN          0x08u

#define MOU_MAX_BUTTONS                 16u
#define MOU_MIN_SAMPLE_RATE             10u
#define MOU_MAX_SAMPLE_RATE             1000u
#define MOU_MAX_QUEUE_BYTES             1048576u

/* Queue push return codes */
#define MOU_PUSH_DROPPED                0u
#define MOU_PUSH_QUEUED                 1u
#define MOU_PUSH_COALESCED              2u

/* Static byte helpers to avoid libc memcpy/memset imports */
static void mou_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void mou_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint16_t mou_read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t mou_read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void mou_write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void mou_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static int32_t mou_sat_add_i32(int32_t a, int32_t b) {
    int32_t sum = (int32_t)((uint32_t)a + (uint32_t)b);
    if (b > 0 && sum < a) {
        return 0x7FFFFFFF;
    }
    if (b < 0 && sum > a) {
        return (int32_t)0x80000000u;
    }
    return sum;
}

/* Circular queue state stored statically (outside wasm32 stack) */
static uint8_t g_queue_buf[MOU_DATA_QUEUE_SIZE * MOU_PACKET_SIZE];
static uint32_t g_queue_capacity = MOU_DATA_QUEUE_SIZE;
static uint32_t g_queue_head = 0u;      /* DataOut index */
static uint32_t g_queue_tail = 0u;      /* DataIn index */
static uint32_t g_queue_count = 0u;     /* InputCount */
static uint32_t g_queue_dropped = 0u;
static uint32_t g_queue_sequence = 0u;  /* SequenceNumber */
static uint32_t g_allow_overflow = 0u;  /* 0 = drop newest, 1 = overwrite oldest */

/* Tracked pressed button bitmask (bits 0..4 for buttons 1..5) */
static uint32_t g_button_mask = 0u;

/* Reusable scratch buffer for host calls */
static uint8_t g_scratch[MOU_SCRATCH_SIZE];

MOU_EXPORT uint32_t mou_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

MOU_EXPORT uint32_t mou_packet_size(void) {
    return MOU_PACKET_SIZE;
}

MOU_EXPORT uint32_t mou_attr_size(void) {
    return MOU_ATTR_SIZE;
}

/*
 * Pack MOUSE_INPUT_DATA (24 bytes, little-endian) per ntddmou.h:
 *   +0  uint16 UnitId
 *   +2  uint16 Flags
 *   +4  uint16 ButtonFlags
 *   +6  int16  ButtonData (wheel delta)
 *   +8  uint32 RawButtons
 *   +12 int32  LastX
 *   +16 int32  LastY
 *   +20 uint32 ExtraInformation
 */
MOU_EXPORT uint32_t mou_encode_packet(
    uint8_t *out_ptr,
    uint32_t unit_id,
    uint32_t flags,
    uint32_t button_flags,
    uint32_t button_data,
    uint32_t raw_buttons,
    uint32_t last_x,
    uint32_t last_y,
    uint32_t extra_info
) {
    if (!out_ptr) {
        return 0u;
    }
    mou_write_u16_le(out_ptr + 0u, (uint16_t)(unit_id & 0xFFFFu));
    mou_write_u16_le(out_ptr + 2u, (uint16_t)(flags & 0xFFFFu));
    mou_write_u16_le(out_ptr + 4u, (uint16_t)(button_flags & 0xFFFFu));
    mou_write_u16_le(out_ptr + 6u, (uint16_t)(button_data & 0xFFFFu));
    mou_write_u32_le(out_ptr + 8u, raw_buttons);
    mou_write_u32_le(out_ptr + 12u, last_x);
    mou_write_u32_le(out_ptr + 16u, last_y);
    mou_write_u32_le(out_ptr + 20u, extra_info);
    return MOU_PACKET_SIZE;
}

/*
 * Decode MOUSE_INPUT_DATA (24 bytes) into an array of 8 uint32_t fields:
 *   [0] UnitId, [1] Flags, [2] ButtonFlags, [3] sign-extended int16 ButtonData,
 *   [4] RawButtons, [5] LastX, [6] LastY, [7] ExtraInformation
 */
MOU_EXPORT uint32_t mou_decode_packet(const uint8_t *in_ptr, uint32_t *out_fields) {
    uint16_t raw_btn_data;
    int32_t signed_btn_data;
    if (!in_ptr || !out_fields) {
        return 0u;
    }
    raw_btn_data = mou_read_u16_le(in_ptr + 6u);
    signed_btn_data = (int32_t)(int16_t)raw_btn_data;

    out_fields[0] = (uint32_t)mou_read_u16_le(in_ptr + 0u);
    out_fields[1] = (uint32_t)mou_read_u16_le(in_ptr + 2u);
    out_fields[2] = (uint32_t)mou_read_u16_le(in_ptr + 4u);
    out_fields[3] = (uint32_t)signed_btn_data;
    out_fields[4] = mou_read_u32_le(in_ptr + 8u);
    out_fields[5] = mou_read_u32_le(in_ptr + 12u);
    out_fields[6] = mou_read_u32_le(in_ptr + 16u);
    out_fields[7] = mou_read_u32_le(in_ptr + 20u);
    return 1u;
}

/*
 * Matches MouseClassServiceCallback (mouclass.c):
 * a packet with MOUSE_ATTRIBUTES_CHANGED is a notification for the raw input
 * thread, not human input for PoSetSystemState(ES_USER_PRESENT).
 */
MOU_EXPORT uint32_t mou_is_user_present_packet(const uint8_t *pkt_ptr) {
    uint16_t flags;
    if (!pkt_ptr) {
        return 0u;
    }
    flags = mou_read_u16_le(pkt_ptr + 2u);
    return (flags & MOUSE_ATTRIBUTES_CHANGED) ? 0u : 1u;
}

/* Queue management */
MOU_EXPORT void mou_queue_flush(void) {
    g_queue_head = 0u;
    g_queue_tail = 0u;
    g_queue_count = 0u;
    g_queue_dropped = 0u;
    mou_zero_bytes(g_queue_buf, MOU_DATA_QUEUE_SIZE * MOU_PACKET_SIZE);
}

MOU_EXPORT uint32_t mou_queue_init(uint32_t capacity) {
    if (capacity == 0u || capacity > MOU_DATA_QUEUE_SIZE) {
        g_queue_capacity = MOU_DATA_QUEUE_SIZE;
    } else {
        g_queue_capacity = capacity;
    }
    g_queue_sequence = 0u;
    g_allow_overflow = 0u;
    mou_queue_flush();
    return g_queue_capacity;
}

MOU_EXPORT void mou_queue_set_allow_overflow(uint32_t allow) {
    g_allow_overflow = allow ? 1u : 0u;
}

MOU_EXPORT uint32_t mou_queue_count(void) {
    return g_queue_count;
}

MOU_EXPORT uint32_t mou_queue_capacity(void) {
    return g_queue_capacity;
}

MOU_EXPORT uint32_t mou_queue_dropped(void) {
    return g_queue_dropped;
}

MOU_EXPORT uint32_t mou_queue_sequence(void) {
    return g_queue_sequence;
}

MOU_EXPORT uint32_t mou_queue_is_empty(void) {
    return g_queue_count == 0u ? 1u : 0u;
}

MOU_EXPORT uint32_t mou_queue_is_full(void) {
    return g_queue_count >= g_queue_capacity ? 1u : 0u;
}

MOU_EXPORT uint32_t mou_queue_push(const uint8_t *pkt_ptr) {
    uint8_t *dst;
    if (!pkt_ptr) {
        return MOU_PUSH_DROPPED;
    }
    if (g_queue_count >= g_queue_capacity) {
        if (!g_allow_overflow) {
            g_queue_dropped++;
            return MOU_PUSH_DROPPED;
        }
        /* Overwrite oldest packet when ALLOW_OVERFLOW is enabled */
        g_queue_head++;
        if (g_queue_head >= g_queue_capacity) {
            g_queue_head = 0u;
        }
        g_queue_count--;
        g_queue_dropped++;
    }
    dst = g_queue_buf + (g_queue_tail * MOU_PACKET_SIZE);
    mou_copy_bytes(dst, pkt_ptr, MOU_PACKET_SIZE);
    g_queue_tail++;
    if (g_queue_tail >= g_queue_capacity) {
        g_queue_tail = 0u;
    }
    g_queue_count++;
    return MOU_PUSH_QUEUED;
}

/*
 * Push a packet, coalescing into the newest queued packet if both are pure
 * relative-move packets with no button/wheel flags, matching UnitId, and
 * matching RawButtons.
 */
MOU_EXPORT uint32_t mou_queue_push_coalesce(const uint8_t *pkt_ptr) {
    uint16_t unit_id;
    uint16_t flags;
    uint16_t btn_flags;
    uint16_t btn_data;
    uint32_t raw_btns;
    if (!pkt_ptr) {
        return MOU_PUSH_DROPPED;
    }
    unit_id = mou_read_u16_le(pkt_ptr + 0u);
    flags = mou_read_u16_le(pkt_ptr + 2u);
    btn_flags = mou_read_u16_le(pkt_ptr + 4u);
    btn_data = mou_read_u16_le(pkt_ptr + 6u);
    raw_btns = mou_read_u32_le(pkt_ptr + 8u);

    if (g_queue_count > 0u &&
        flags == MOUSE_MOVE_RELATIVE &&
        btn_flags == 0u &&
        btn_data == 0u) {
        uint32_t last_idx = (g_queue_tail == 0u)
            ? (g_queue_capacity - 1u)
            : (g_queue_tail - 1u);
        uint8_t *prev = g_queue_buf + (last_idx * MOU_PACKET_SIZE);

        if (mou_read_u16_le(prev + 0u) == unit_id &&
            mou_read_u16_le(prev + 2u) == MOUSE_MOVE_RELATIVE &&
            mou_read_u16_le(prev + 4u) == 0u &&
            mou_read_u16_le(prev + 6u) == 0u &&
            mou_read_u32_le(prev + 8u) == raw_btns) {
            int32_t px = (int32_t)mou_read_u32_le(prev + 12u);
            int32_t py = (int32_t)mou_read_u32_le(prev + 16u);
            int32_t dx = (int32_t)mou_read_u32_le(pkt_ptr + 12u);
            int32_t dy = (int32_t)mou_read_u32_le(pkt_ptr + 16u);

            mou_write_u32_le(prev + 12u, (uint32_t)mou_sat_add_i32(px, dx));
            mou_write_u32_le(prev + 16u, (uint32_t)mou_sat_add_i32(py, dy));
            mou_write_u32_le(prev + 20u, mou_read_u32_le(pkt_ptr + 20u));
            return MOU_PUSH_COALESCED;
        }
    }

    return mou_queue_push(pkt_ptr);
}

MOU_EXPORT uint32_t mou_queue_pop(uint8_t *out_ptr) {
    const uint8_t *src;
    if (!out_ptr || g_queue_count == 0u) {
        return 0u;
    }
    src = g_queue_buf + (g_queue_head * MOU_PACKET_SIZE);
    mou_copy_bytes(out_ptr, src, MOU_PACKET_SIZE);
    g_queue_head++;
    if (g_queue_head >= g_queue_capacity) {
        g_queue_head = 0u;
    }
    g_queue_count--;
    g_queue_sequence++;
    return 1u;
}

MOU_EXPORT uint32_t mou_queue_peek(uint8_t *out_ptr) {
    const uint8_t *src;
    if (!out_ptr || g_queue_count == 0u) {
        return 0u;
    }
    src = g_queue_buf + (g_queue_head * MOU_PACKET_SIZE);
    mou_copy_bytes(out_ptr, src, MOU_PACKET_SIZE);
    return 1u;
}

/*
 * Bulk enqueue similar to MouseClassServiceCallback circular copy.
 * Returns number of packets consumed from in_ptr.
 */
MOU_EXPORT uint32_t mou_queue_push_batch(const uint8_t *in_ptr, uint32_t count) {
    uint32_t i;
    uint32_t consumed = 0u;
    if (!in_ptr) {
        return 0u;
    }
    for (i = 0u; i < count; i++) {
        uint32_t res = mou_queue_push(in_ptr + (i * MOU_PACKET_SIZE));
        if (res != MOU_PUSH_DROPPED) {
            consumed++;
        } else if (!g_allow_overflow) {
            g_queue_dropped += (count - i - 1u);
            break;
        }
    }
    return consumed;
}

/*
 * Bulk dequeue similar to MouseClassReadCopyData.
 * Returns number of packets copied to out_ptr.
 */
MOU_EXPORT uint32_t mou_queue_pop_batch(uint8_t *out_ptr, uint32_t max_count) {
    uint32_t i;
    uint32_t popped = 0u;
    if (!out_ptr) {
        return 0u;
    }
    for (i = 0u; i < max_count; i++) {
        if (!mou_queue_pop(out_ptr + (i * MOU_PACKET_SIZE))) {
            break;
        }
        popped++;
    }
    return popped;
}

/* Button transition tracking and validation */
MOU_EXPORT void mou_buttons_reset(void) {
    g_button_mask = 0u;
}

MOU_EXPORT uint32_t mou_buttons_get_mask(void) {
    return g_button_mask;
}

/*
 * Decode ButtonFlags against prev_mask (bits 0..4 = buttons 1..5).
 * Return value packs:
 *   bits 0..4: updated pressed button mask
 *   bit 8:     MOU_BTN_WARN_MISMATCH (DOWN while already down, or UP while up)
 *   bit 9:     MOU_BTN_WARN_CONFLICT (both DOWN and UP set for same button)
 *   bit 10:    MOU_BTN_INFO_WHEEL (MOUSE_WHEEL flag set)
 *   bit 11:    MOU_BTN_WARN_UNKNOWN_FLAG (bits outside 0x07FF set)
 */
MOU_EXPORT uint32_t mou_buttons_decode(uint32_t prev_mask, uint32_t button_flags) {
    uint32_t mask = prev_mask & 0x1Fu;
    uint32_t status = 0u;
    uint32_t b;

    if ((button_flags & ~MOUSE_KNOWN_BUTTON_FLAGS) != 0u) {
        status |= MOU_BTN_WARN_UNKNOWN_FLAG;
    }
    if ((button_flags & MOUSE_WHEEL) != 0u) {
        status |= MOU_BTN_INFO_WHEEL;
    }

    for (b = 0u; b < 5u; b++) {
        uint32_t down_bit = 1u << (b * 2u);
        uint32_t up_bit = 1u << (b * 2u + 1u);
        uint32_t btn_bit = 1u << b;
        uint32_t is_down = (button_flags & down_bit) ? 1u : 0u;
        uint32_t is_up = (button_flags & up_bit) ? 1u : 0u;

        if (is_down && is_up) {
            status |= MOU_BTN_WARN_CONFLICT;
            continue;
        }
        if (is_down) {
            if (mask & btn_bit) {
                status |= MOU_BTN_WARN_MISMATCH;
            }
            mask |= btn_bit;
        } else if (is_up) {
            if (!(mask & btn_bit)) {
                status |= MOU_BTN_WARN_MISMATCH;
            }
            mask &= ~btn_bit;
        }
    }

    return mask | status;
}

MOU_EXPORT uint32_t mou_buttons_apply(uint32_t button_flags) {
    uint32_t result = mou_buttons_decode(g_button_mask, button_flags);
    g_button_mask = result & 0x1Fu;
    return result;
}

/* MOUSE_ATTRIBUTES validator and encoder (ntddmou.h) */
static uint32_t mou_is_valid_hardware_id(uint32_t mouse_id) {
    switch (mouse_id) {
    case MOUSE_INPORT_HARDWARE:
    case MOUSE_I8042_HARDWARE:
    case MOUSE_SERIAL_HARDWARE:
    case BALLPOINT_I8042_HARDWARE:
    case BALLPOINT_SERIAL_HARDWARE:
    case WHEELMOUSE_I8042_HARDWARE:
    case WHEELMOUSE_SERIAL_HARDWARE:
    case MOUSE_HID_HARDWARE:
    case WHEELMOUSE_HID_HARDWARE:
        return 1u;
    default:
        return 0u;
    }
}

/*
 * Returns 0 if valid, otherwise a bitmask of MOU_ATTR_ERR_* flags.
 */
MOU_EXPORT uint32_t mou_validate_attributes(
    uint32_t mouse_id,
    uint32_t num_buttons,
    uint32_t sample_rate,
    uint32_t queue_len_bytes
) {
    uint32_t err = 0u;

    if (!mou_is_valid_hardware_id(mouse_id)) {
        err |= MOU_ATTR_ERR_ID;
    }
    if (num_buttons == 0u || num_buttons > MOU_MAX_BUTTONS) {
        err |= MOU_ATTR_ERR_BUTTONS;
    }
    if (sample_rate != 0u &&
        (sample_rate < MOU_MIN_SAMPLE_RATE || sample_rate > MOU_MAX_SAMPLE_RATE)) {
        err |= MOU_ATTR_ERR_SAMPLE_RATE;
    }
    if (queue_len_bytes < MOU_PACKET_SIZE ||
        queue_len_bytes > MOU_MAX_QUEUE_BYTES ||
        (queue_len_bytes % MOU_PACKET_SIZE) != 0u) {
        err |= MOU_ATTR_ERR_QUEUE_LEN;
    }

    return err;
}

/*
 * Encode MOUSE_ATTRIBUTES (12 bytes with natural NT alignment):
 *   +0 uint16 MouseIdentifier
 *   +2 uint16 NumberOfButtons
 *   +4 uint16 SampleRate
 *   +6 uint16 Padding
 *   +8 uint32 InputDataQueueLength
 */
MOU_EXPORT uint32_t mou_encode_attributes(
    uint8_t *out_ptr,
    uint32_t mouse_id,
    uint32_t num_buttons,
    uint32_t sample_rate,
    uint32_t queue_len_bytes
) {
    if (!out_ptr) {
        return 0u;
    }
    mou_write_u16_le(out_ptr + 0u, (uint16_t)(mouse_id & 0xFFFFu));
    mou_write_u16_le(out_ptr + 2u, (uint16_t)(num_buttons & 0xFFFFu));
    mou_write_u16_le(out_ptr + 4u, (uint16_t)(sample_rate & 0xFFFFu));
    mou_write_u16_le(out_ptr + 6u, 0u);
    mou_write_u32_le(out_ptr + 8u, queue_len_bytes);
    return MOU_ATTR_SIZE;
}

/* IOCTL_MOUSE_* classifier matching MouseClassDeviceControl + kbdmou.h */
MOU_EXPORT uint32_t mou_classify_ioctl(uint32_t ioctl_code) {
    uint32_t dev_type;
    switch (ioctl_code) {
    case IOCTL_MOUSE_QUERY_ATTRIBUTES:
        return MOU_IOCTL_QUERY_ATTRIBUTES;
    case IOCTL_MOUSE_INSERT_DATA:
        return MOU_IOCTL_INSERT_DATA;
    case IOCTL_INTERNAL_MOUSE_CONNECT:
        return MOU_IOCTL_INTERNAL_CONNECT;
    case IOCTL_INTERNAL_MOUSE_DISCONNECT:
        return MOU_IOCTL_INTERNAL_DISCONNECT;
    case IOCTL_INTERNAL_MOUSE_ENABLE:
        return MOU_IOCTL_INTERNAL_ENABLE;
    case IOCTL_INTERNAL_MOUSE_DISABLE:
        return MOU_IOCTL_INTERNAL_DISABLE;
    default:
        break;
    }
    dev_type = (ioctl_code >> 16) & 0xFFFFu;
    if (dev_type == FILE_DEVICE_MOUSE) {
        return MOU_IOCTL_OTHER_MOUSE;
    }
    return MOU_IOCTL_UNKNOWN;
}

/*
 * Absolute (0..65535) to pixel (0..screen_dim-1) coordinate scaling.
 * Avoids 64-bit arithmetic: clamps abs_coord and screen_dim to 65535 so
 * (65535 * 65534 + 32767) fits comfortably in uint32_t.
 */
MOU_EXPORT uint32_t mou_scale_abs_to_pixel(uint32_t abs_coord, uint32_t screen_dim) {
    uint32_t max_px;
    if (screen_dim <= 1u) {
        return 0u;
    }
    if (abs_coord > 65535u) {
        abs_coord = 65535u;
    }
    if (screen_dim > 65535u) {
        screen_dim = 65535u;
    }
    max_px = screen_dim - 1u;
    return (abs_coord * max_px + 32767u) / 65535u;
}

/*
 * Inverse helper: pixel (0..screen_dim-1) to absolute (0..65535).
 */
MOU_EXPORT uint32_t mou_scale_pixel_to_abs(uint32_t pixel_coord, uint32_t screen_dim) {
    uint32_t max_px;
    if (screen_dim <= 1u) {
        return 0u;
    }
    if (screen_dim > 65535u) {
        screen_dim = 65535u;
    }
    max_px = screen_dim - 1u;
    if (pixel_coord >= max_px) {
        return 65535u;
    }
    return (pixel_coord * 65535u + (max_px / 2u)) / max_px;
}
