/*
 * NT 5.1 (Windows XP SP1) HID Class Driver (hidclass.sys / drivers/wdm/input/hidclass)
 * top-level collection (TLC) slot table, per-collection input report ring buffer,
 * report ID dispatcher, ping-pong IRP state machine + selective-suspend idle counter,
 * and HID IOCTL code classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/input/hidclass/local.h:
 *       HID_DEFAULT_IDLE_TIME (5 s), MIN_PINGPONG_IRPS (2),
 *       PINGPONG_START_READ (0x01), PINGPONG_END_READ (0x02),
 *       PINGPONG_IMMEDIATE_READ (0x03),
 *       MIN_POLL_INTERVAL_MSEC (1), MAX_POLL_INTERVAL_MSEC (10000),
 *       DEFAULT_POLL_INTERVAL_MSEC (5),
 *       enum deviceState (DEVICE_STATE_INITIALIZED..DEVICE_STATE_REMOVED),
 *       enum collectionState (COLLECTION_STATE_UNINITIALIZED..COLLECTION_STATE_REMOVING),
 *       IdleUninitialized (0)..IdleComplete (5),
 *       HIDCLASS_COLLECTION, HIDCLASS_PINGPONG, FDO_EXTENSION
 *   - drivers/wdm/input/hidclass/read.c:
 *       HidpIrpMajorRead, EnqueueInterruptReadIrp, DequeueInterruptReadIrp,
 *       polled vs interrupt read routing, buffer length check
 *   - drivers/wdm/input/hidclass/write.c:
 *       HidpIrpMajorWrite, report ID lookup via GetReportIdentifier,
 *       implicit report ID 0 handling
 *   - drivers/wdm/input/hidclass/pingpong.c:
 *       HidpInitializePingPongIrps, HidpSubmitInterruptRead,
 *       HidpProcessInterruptReport, ReadInterlock loop guard,
 *       backoff timer state
 *   - drivers/wdm/input/hidclass/polled.c:
 *       CompleteQueuedIrpsForPolled, secure read mode gating
 *   - drivers/wdm/input/hidclass/idle.c:
 *       HID_IDLE_SCAN_INTERVAL (1 s), idle count / timeout / cancel semantics
 *   - drivers/wdm/input/hidclass/fdoext.c:
 *       global FDO list registration concept (single FDO model here)
 *   - public/ddk/inc/wdm/wdm.h:
 *       FILE_DEVICE_KEYBOARD (0x0000000b), CTL_CODE()
 *   - public/ddk/inc/wdm/hidclass.h:
 *       upper-edge IOCTL_HID_* definitions
 *   - public/ddk/inc/wdm/hidport.h:
 *       internal class/minidriver IOCTL_HID_* definitions
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants from local.h ---- */

#define HID_MAX_COLLECTIONS         16U
#define HID_MAX_RING_DEPTH          64U
#define HID_DEFAULT_RING_DEPTH      16U
#define HID_MAX_REPORT_BYTES        64U
#define HID_MAX_REPORT_IDS          32U
#define HID_MAX_PINGPONGS           8U
#define MIN_PINGPONG_IRPS           2U

#define PINGPONG_START_READ         0x01U
#define PINGPONG_END_READ           0x02U
#define PINGPONG_IMMEDIATE_READ     0x03U

#define MIN_POLL_INTERVAL_MSEC      1U
#define MAX_POLL_INTERVAL_MSEC      10000U
#define DEFAULT_POLL_INTERVAL_MSEC  5U

#define HID_DEFAULT_IDLE_TIME       5U
#define HID_IDLE_SCAN_INTERVAL      1U

/* enum deviceState (local.h) */
#define DEVICE_STATE_INITIALIZED    1U
#define DEVICE_STATE_STARTING       2U
#define DEVICE_STATE_START_SUCCESS  3U
#define DEVICE_STATE_START_FAILURE  4U
#define DEVICE_STATE_STOPPING       5U
#define DEVICE_STATE_STOPPED        6U
#define DEVICE_STATE_REMOVING       7U
#define DEVICE_STATE_REMOVED        8U

/* enum collectionState (local.h) */
#define COLLECTION_STATE_UNINITIALIZED  1U
#define COLLECTION_STATE_INITIALIZED    2U
#define COLLECTION_STATE_RUNNING        3U
#define COLLECTION_STATE_STOPPING       4U
#define COLLECTION_STATE_STOPPED        5U
#define COLLECTION_STATE_REMOVING       6U

/* Idle states (local.h) */
#define IDLE_UNINITIALIZED          0U
#define IDLE_DISABLED               1U
#define IDLE_WAITING                2U
#define IDLE_IRP_SENT               3U
#define IDLE_CALLBACK_RECEIVED      4U
#define IDLE_COMPLETE               5U

/* Ping-pong IRP state machine states */
#define HID_PP_IDLE                 0U
#define HID_PP_PENDING              1U
#define HID_PP_COMPLETING           2U
#define HID_PP_CANCELLED            3U
#define HID_PP_DEVICE_REMOVED       4U

/* NTSTATUS subset used for return values */
#define STATUS_SUCCESS              0x00000000U
#define STATUS_PENDING              0x00000103U
#define STATUS_INVALID_PARAMETER    0xC000000DU
#define STATUS_INVALID_BUFFER_SIZE  0xC0000206U
#define STATUS_DEVICE_NOT_CONNECTED 0xC000009DU
#define STATUS_CANCELLED            0xC0000120U
#define STATUS_BUFFER_TOO_SMALL     0xC0000023U
#define STATUS_NO_MORE_ENTRIES      0x8000001AU

/* CTL_CODE macros (wdm.h, hidclass.h, hidport.h) */
#define FILE_DEVICE_KEYBOARD        0x0000000bU
#define METHOD_BUFFERED             0U
#define METHOD_IN_DIRECT            1U
#define METHOD_OUT_DIRECT           2U
#define METHOD_NEITHER              3U
#define FILE_ANY_ACCESS             0U

#define HID_MAKE_CTL(func, method) \
    ((FILE_DEVICE_KEYBOARD << 16) | (FILE_ANY_ACCESS << 14) | ((func) << 2) | (method))

#define HID_CTL_CODE(id)            HID_MAKE_CTL((id), METHOD_NEITHER)
#define HID_BUFFER_CTL_CODE(id)     HID_MAKE_CTL((id), METHOD_BUFFERED)
#define HID_IN_CTL_CODE(id)         HID_MAKE_CTL((id), METHOD_IN_DIRECT)
#define HID_OUT_CTL_CODE(id)        HID_MAKE_CTL((id), METHOD_OUT_DIRECT)

/* Internal class/minidriver IOCTLs (public/ddk/inc/wdm/hidport.h) */
#define IOCTL_HID_GET_DEVICE_DESCRIPTOR          HID_CTL_CODE(0U)
#define IOCTL_HID_GET_REPORT_DESCRIPTOR          HID_CTL_CODE(1U)
#define IOCTL_HID_READ_REPORT                    HID_CTL_CODE(2U)
#define IOCTL_HID_WRITE_REPORT                   HID_CTL_CODE(3U)
#define IOCTL_HID_GET_STRING                     HID_CTL_CODE(4U)
#define IOCTL_HID_ACTIVATE_DEVICE                HID_CTL_CODE(7U)
#define IOCTL_HID_DEACTIVATE_DEVICE              HID_CTL_CODE(8U)
#define IOCTL_HID_GET_DEVICE_ATTRIBUTES          HID_CTL_CODE(9U)
#define IOCTL_HID_SEND_IDLE_NOTIFICATION_REQUEST HID_CTL_CODE(10U)

/* Upper-edge IOCTLs (public/ddk/inc/wdm/hidclass.h) */
#define IOCTL_HID_GET_DRIVER_CONFIG              HID_BUFFER_CTL_CODE(100U)
#define IOCTL_HID_SET_DRIVER_CONFIG              HID_BUFFER_CTL_CODE(101U)
#define IOCTL_HID_GET_POLL_FREQUENCY_MSEC        HID_BUFFER_CTL_CODE(102U)
#define IOCTL_HID_SET_POLL_FREQUENCY_MSEC        HID_BUFFER_CTL_CODE(103U)
#define IOCTL_GET_NUM_DEVICE_INPUT_BUFFERS       HID_BUFFER_CTL_CODE(104U)
#define IOCTL_SET_NUM_DEVICE_INPUT_BUFFERS       HID_BUFFER_CTL_CODE(105U)
#define IOCTL_HID_GET_COLLECTION_INFORMATION     HID_BUFFER_CTL_CODE(106U)

#define IOCTL_HID_GET_COLLECTION_DESCRIPTOR      HID_CTL_CODE(100U)
#define IOCTL_HID_FLUSH_QUEUE                    HID_CTL_CODE(101U)

#define IOCTL_HID_SET_FEATURE                    HID_IN_CTL_CODE(100U)
#define IOCTL_HID_SET_OUTPUT_REPORT              HID_IN_CTL_CODE(101U)

#define IOCTL_HID_GET_FEATURE                    HID_OUT_CTL_CODE(100U)
#define IOCTL_GET_PHYSICAL_DESCRIPTOR            HID_OUT_CTL_CODE(102U)
#define IOCTL_HID_GET_HARDWARE_ID                HID_OUT_CTL_CODE(103U)
#define IOCTL_HID_GET_INPUT_REPORT               HID_OUT_CTL_CODE(104U)
#define IOCTL_HID_GET_MANUFACTURER_STRING        HID_OUT_CTL_CODE(110U)
#define IOCTL_HID_GET_PRODUCT_STRING             HID_OUT_CTL_CODE(111U)
#define IOCTL_HID_GET_SERIALNUMBER_STRING        HID_OUT_CTL_CODE(112U)
#define IOCTL_HID_GET_INDEXED_STRING             HID_OUT_CTL_CODE(120U)
#define IOCTL_HID_GET_MS_GENRE_DESCRIPTOR        HID_OUT_CTL_CODE(121U)

#define IOCTL_HID_ENABLE_SECURE_READ             HID_CTL_CODE(130U)
#define IOCTL_HID_DISABLE_SECURE_READ            HID_CTL_CODE(131U)

/* IOCTL classifier kind codes */
#define HID_IOCTL_UNKNOWN                        0U
#define HID_IOCTL_GET_DEVICE_DESCRIPTOR          1U
#define HID_IOCTL_GET_REPORT_DESCRIPTOR          2U
#define HID_IOCTL_READ_REPORT                    3U
#define HID_IOCTL_WRITE_REPORT                   4U
#define HID_IOCTL_GET_STRING                     5U
#define HID_IOCTL_ACTIVATE_DEVICE                6U
#define HID_IOCTL_DEACTIVATE_DEVICE              7U
#define HID_IOCTL_GET_DEVICE_ATTRIBUTES          8U
#define HID_IOCTL_SEND_IDLE_NOTIFICATION_REQUEST 9U
#define HID_IOCTL_GET_DRIVER_CONFIG              10U
#define HID_IOCTL_SET_DRIVER_CONFIG              11U
#define HID_IOCTL_GET_POLL_FREQUENCY_MSEC        12U
#define HID_IOCTL_SET_POLL_FREQUENCY_MSEC        13U
#define HID_IOCTL_GET_NUM_INPUT_BUFFERS          14U
#define HID_IOCTL_SET_NUM_INPUT_BUFFERS          15U
#define HID_IOCTL_GET_COLLECTION_INFORMATION     16U
#define HID_IOCTL_GET_COLLECTION_DESCRIPTOR      17U
#define HID_IOCTL_FLUSH_QUEUE                    18U
#define HID_IOCTL_SET_FEATURE                    19U
#define HID_IOCTL_SET_OUTPUT_REPORT              20U
#define HID_IOCTL_GET_FEATURE                    21U
#define HID_IOCTL_GET_PHYSICAL_DESCRIPTOR        22U
#define HID_IOCTL_GET_HARDWARE_ID                23U
#define HID_IOCTL_GET_INPUT_REPORT               24U
#define HID_IOCTL_GET_MANUFACTURER_STRING        25U
#define HID_IOCTL_GET_PRODUCT_STRING             26U
#define HID_IOCTL_GET_SERIALNUMBER_STRING        27U
#define HID_IOCTL_GET_INDEXED_STRING             28U
#define HID_IOCTL_GET_MS_GENRE_DESCRIPTOR        29U
#define HID_IOCTL_ENABLE_SECURE_READ             30U
#define HID_IOCTL_DISABLE_SECURE_READ            31U

/* ---- Static freestanding storage (no heap, no large stack locals) ---- */

static void hid_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void hid_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

/* Top-level collection (TLC) slot entry (models HIDCLASS_COLLECTION) */
typedef struct {
    uint8_t  in_use;
    uint8_t  enabled;
    uint8_t  polled;
    uint8_t  secure_read;
    uint16_t usage_page;
    uint16_t usage;
    uint32_t collection_number;
    uint32_t input_len;
    uint32_t output_len;
    uint32_t feature_len;
    uint32_t open_count;
    uint32_t poll_interval_msec;
    uint32_t state;
} hid_tlc_t;

/* Input report ring metadata per TLC */
typedef struct {
    uint32_t head;
    uint32_t tail;
    uint32_t count;
    uint32_t depth;
    uint32_t drop_count;
    uint32_t total_pushed;
    uint32_t total_popped;
} hid_ring_meta_t;

/* Report ID routing entry (models HIDP_REPORT_IDS) */
typedef struct {
    uint8_t  in_use;
    uint8_t  report_id;
    uint16_t reserved;
    uint32_t collection_mask;
    uint32_t input_len;
    uint32_t output_len;
    uint32_t feature_len;
} hid_report_id_t;

/* Ping-pong IRP slot (models HIDCLASS_PINGPONG) */
typedef struct {
    uint32_t state;
    uint32_t interlock;
    uint32_t completed_count;
    uint32_t cancelled_count;
    uint32_t error_count;
    uint8_t  backoff_active;
    uint8_t  reserved[3];
} hid_pingpong_t;

static hid_tlc_t       g_tlc[HID_MAX_COLLECTIONS];
static hid_ring_meta_t g_ring_meta[HID_MAX_COLLECTIONS];
static uint32_t        g_ring_len[HID_MAX_COLLECTIONS][HID_MAX_RING_DEPTH];
static uint8_t         g_ring_data[HID_MAX_COLLECTIONS][HID_MAX_RING_DEPTH][HID_MAX_REPORT_BYTES];

static hid_report_id_t g_report_ids[HID_MAX_REPORT_IDS];

static hid_pingpong_t  g_pp[HID_MAX_PINGPONGS];
static uint32_t        g_pp_count = MIN_PINGPONG_IRPS;
static uint8_t         g_pp_polled = 0U;
static uint32_t        g_device_state = DEVICE_STATE_START_SUCCESS;
static uint32_t        g_outstanding_requests = 0U;

/* Selective-suspend idle context (models idle.c) */
static uint32_t        g_idle_state = IDLE_UNINITIALIZED;
static uint32_t        g_idle_timeout_sec = HID_DEFAULT_IDLE_TIME;
static uint32_t        g_idle_elapsed_sec = 0U;
static uint8_t         g_idle_enabled = 0U;

/* Staging buffer for multi-byte report transfers from JS */
static uint8_t         g_staging[HID_MAX_REPORT_BYTES];

static uint32_t clamp_poll_interval(uint32_t msec) {
    if (msec < MIN_POLL_INTERVAL_MSEC) {
        return MIN_POLL_INTERVAL_MSEC;
    }
    if (msec > MAX_POLL_INTERVAL_MSEC) {
        return MAX_POLL_INTERVAL_MSEC;
    }
    return msec;
}

static void reset_ring_slot(uint32_t slot) {
    uint32_t i;
    g_ring_meta[slot].head = 0U;
    g_ring_meta[slot].tail = 0U;
    g_ring_meta[slot].count = 0U;
    g_ring_meta[slot].depth = HID_DEFAULT_RING_DEPTH;
    g_ring_meta[slot].drop_count = 0U;
    g_ring_meta[slot].total_pushed = 0U;
    g_ring_meta[slot].total_popped = 0U;
    for (i = 0U; i < HID_MAX_RING_DEPTH; i++) {
        g_ring_len[slot][i] = 0U;
    }
}

static void reset_tlc_slot(uint32_t slot) {
    g_tlc[slot].in_use = 0U;
    g_tlc[slot].enabled = 0U;
    g_tlc[slot].polled = 0U;
    g_tlc[slot].secure_read = 0U;
    g_tlc[slot].usage_page = 0U;
    g_tlc[slot].usage = 0U;
    g_tlc[slot].collection_number = 0U;
    g_tlc[slot].input_len = 0U;
    g_tlc[slot].output_len = 0U;
    g_tlc[slot].feature_len = 0U;
    g_tlc[slot].open_count = 0U;
    g_tlc[slot].poll_interval_msec = DEFAULT_POLL_INTERVAL_MSEC;
    g_tlc[slot].state = COLLECTION_STATE_UNINITIALIZED;
}

/* ---- 1. Global reset and staging buffer ---- */

WASM_EXPORT void hid_reset_all(void) {
    uint32_t i;
    for (i = 0U; i < HID_MAX_COLLECTIONS; i++) {
        reset_tlc_slot(i);
        reset_ring_slot(i);
    }
    for (i = 0U; i < HID_MAX_REPORT_IDS; i++) {
        g_report_ids[i].in_use = 0U;
        g_report_ids[i].report_id = 0U;
        g_report_ids[i].reserved = 0U;
        g_report_ids[i].collection_mask = 0U;
        g_report_ids[i].input_len = 0U;
        g_report_ids[i].output_len = 0U;
        g_report_ids[i].feature_len = 0U;
    }
    for (i = 0U; i < HID_MAX_PINGPONGS; i++) {
        g_pp[i].state = HID_PP_IDLE;
        g_pp[i].interlock = PINGPONG_END_READ;
        g_pp[i].completed_count = 0U;
        g_pp[i].cancelled_count = 0U;
        g_pp[i].error_count = 0U;
        g_pp[i].backoff_active = 0U;
        g_pp[i].reserved[0] = 0U;
        g_pp[i].reserved[1] = 0U;
        g_pp[i].reserved[2] = 0U;
    }
    g_pp_count = MIN_PINGPONG_IRPS;
    g_pp_polled = 0U;
    g_device_state = DEVICE_STATE_START_SUCCESS;
    g_outstanding_requests = 0U;
    g_idle_state = IDLE_UNINITIALIZED;
    g_idle_timeout_sec = HID_DEFAULT_IDLE_TIME;
    g_idle_elapsed_sec = 0U;
    g_idle_enabled = 0U;
    hid_zero_bytes(g_staging, HID_MAX_REPORT_BYTES);
}

WASM_EXPORT void hid_staging_clear(void) {
    hid_zero_bytes(g_staging, HID_MAX_REPORT_BYTES);
}

WASM_EXPORT void hid_staging_write_byte(uint32_t offset, uint8_t value) {
    if (offset < HID_MAX_REPORT_BYTES) {
        g_staging[offset] = value;
    }
}

WASM_EXPORT uint32_t hid_staging_read_byte(uint32_t offset) {
    if (offset >= HID_MAX_REPORT_BYTES) {
        return 0U;
    }
    return (uint32_t)g_staging[offset];
}

WASM_EXPORT uint32_t hid_staging_ptr(void) {
    return (uint32_t)(uintptr_t)&g_staging[0];
}

/* ---- 2. Top-level collection (TLC) slot table ---- */

WASM_EXPORT uint32_t hid_tlc_register(
    uint32_t usage_page,
    uint32_t usage,
    uint32_t collection_number,
    uint32_t input_len,
    uint32_t output_len,
    uint32_t feature_len
) {
    uint32_t slot;
    if (input_len > HID_MAX_REPORT_BYTES ||
        output_len > HID_MAX_REPORT_BYTES ||
        feature_len > HID_MAX_REPORT_BYTES) {
        return 0xFFFFFFFFU;
    }
    for (slot = 0U; slot < HID_MAX_COLLECTIONS; slot++) {
        if (!g_tlc[slot].in_use) {
            reset_tlc_slot(slot);
            reset_ring_slot(slot);
            g_tlc[slot].in_use = 1U;
            g_tlc[slot].enabled = 1U;
            g_tlc[slot].usage_page = (uint16_t)(usage_page & 0xFFFFU);
            g_tlc[slot].usage = (uint16_t)(usage & 0xFFFFU);
            g_tlc[slot].collection_number = collection_number;
            g_tlc[slot].input_len = input_len;
            g_tlc[slot].output_len = output_len;
            g_tlc[slot].feature_len = feature_len;
            g_tlc[slot].state = COLLECTION_STATE_RUNNING;
            return slot;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t hid_tlc_unregister(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    reset_tlc_slot(slot);
    reset_ring_slot(slot);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_open(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    g_tlc[slot].open_count++;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_close(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    if (g_tlc[slot].open_count > 0U) {
        g_tlc[slot].open_count--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_set_enabled(uint32_t slot, uint8_t enabled) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    g_tlc[slot].enabled = enabled ? 1U : 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_set_polled(uint32_t slot, uint8_t polled) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    g_tlc[slot].polled = polled ? 1U : 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_set_poll_interval(uint32_t slot, uint32_t msec) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    g_tlc[slot].poll_interval_msec = clamp_poll_interval(msec);
    return g_tlc[slot].poll_interval_msec;
}

WASM_EXPORT uint32_t hid_tlc_set_secure_read(uint32_t slot, uint8_t enabled) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    g_tlc[slot].secure_read = enabled ? 1U : 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_set_state(uint32_t slot, uint32_t state) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    if (state < COLLECTION_STATE_UNINITIALIZED || state > COLLECTION_STATE_REMOVING) {
        return STATUS_INVALID_PARAMETER;
    }
    g_tlc[slot].state = state;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_tlc_get_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < HID_MAX_COLLECTIONS; i++) {
        if (g_tlc[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t hid_tlc_find_by_number(uint32_t collection_number) {
    uint32_t i;
    for (i = 0U; i < HID_MAX_COLLECTIONS; i++) {
        if (g_tlc[i].in_use && g_tlc[i].collection_number == collection_number) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t hid_tlc_get_usage_page(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return (uint32_t)g_tlc[slot].usage_page;
}

WASM_EXPORT uint32_t hid_tlc_get_usage(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return (uint32_t)g_tlc[slot].usage;
}

WASM_EXPORT uint32_t hid_tlc_get_collection_number(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return g_tlc[slot].collection_number;
}

WASM_EXPORT uint32_t hid_tlc_get_input_len(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return g_tlc[slot].input_len;
}

WASM_EXPORT uint32_t hid_tlc_get_output_len(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return g_tlc[slot].output_len;
}

WASM_EXPORT uint32_t hid_tlc_get_feature_len(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return g_tlc[slot].feature_len;
}

WASM_EXPORT uint32_t hid_tlc_get_open_count(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return g_tlc[slot].open_count;
}

WASM_EXPORT uint32_t hid_tlc_get_state(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return COLLECTION_STATE_UNINITIALIZED;
    }
    return g_tlc[slot].state;
}

WASM_EXPORT uint32_t hid_tlc_is_enabled(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return (uint32_t)g_tlc[slot].enabled;
}

WASM_EXPORT uint32_t hid_tlc_is_polled(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return (uint32_t)g_tlc[slot].polled;
}

WASM_EXPORT uint32_t hid_tlc_get_poll_interval(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return g_tlc[slot].poll_interval_msec;
}

WASM_EXPORT uint32_t hid_tlc_is_secure_read(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    return (uint32_t)g_tlc[slot].secure_read;
}

/* ---- 3. Input report ring buffer per collection ---- */

WASM_EXPORT uint32_t hid_ring_set_depth(uint32_t slot, uint32_t depth) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    if (depth < 1U || depth > HID_MAX_RING_DEPTH) {
        return STATUS_INVALID_PARAMETER;
    }
    g_ring_meta[slot].head = 0U;
    g_ring_meta[slot].tail = 0U;
    g_ring_meta[slot].count = 0U;
    g_ring_meta[slot].depth = depth;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_ring_get_depth(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS) {
        return 0U;
    }
    return g_ring_meta[slot].depth;
}

WASM_EXPORT uint32_t hid_ring_get_count(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS) {
        return 0U;
    }
    return g_ring_meta[slot].count;
}

WASM_EXPORT uint32_t hid_ring_get_drops(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS) {
        return 0U;
    }
    return g_ring_meta[slot].drop_count;
}

WASM_EXPORT uint32_t hid_ring_get_pushed(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS) {
        return 0U;
    }
    return g_ring_meta[slot].total_pushed;
}

WASM_EXPORT uint32_t hid_ring_get_popped(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS) {
        return 0U;
    }
    return g_ring_meta[slot].total_popped;
}

WASM_EXPORT uint32_t hid_ring_flush(uint32_t slot) {
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return STATUS_INVALID_PARAMETER;
    }
    g_ring_meta[slot].head = 0U;
    g_ring_meta[slot].tail = 0U;
    g_ring_meta[slot].count = 0U;
    return STATUS_SUCCESS;
}

static uint32_t ring_push_internal(uint32_t slot, const uint8_t *buf, uint32_t len) {
    hid_ring_meta_t *m;
    uint32_t idx;
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use || !g_tlc[slot].enabled) {
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    if (len == 0U || len > HID_MAX_REPORT_BYTES) {
        return STATUS_INVALID_BUFFER_SIZE;
    }
    m = &g_ring_meta[slot];
    if (m->depth == 0U || m->depth > HID_MAX_RING_DEPTH) {
        m->depth = HID_DEFAULT_RING_DEPTH;
    }
    /* Match hidclass client queue overflow behavior: drop oldest report and count drop */
    if (m->count >= m->depth) {
        m->tail = (m->tail + 1U) % m->depth;
        m->count--;
        m->drop_count++;
    }
    idx = m->head;
    hid_copy_bytes(g_ring_data[slot][idx], buf, len);
    g_ring_len[slot][idx] = len;
    m->head = (m->head + 1U) % m->depth;
    m->count++;
    m->total_pushed++;
    /* Activity resets selective-suspend idle timer */
    g_idle_elapsed_sec = 0U;
    if (g_idle_state == IDLE_CALLBACK_RECEIVED || g_idle_state == IDLE_COMPLETE) {
        g_idle_state = g_idle_enabled ? IDLE_WAITING : IDLE_DISABLED;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_ring_push_staging(uint32_t slot, uint32_t len) {
    return ring_push_internal(slot, g_staging, len);
}

WASM_EXPORT uint32_t hid_ring_push(uint32_t slot, uint32_t ptr, uint32_t len) {
    if (ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    return ring_push_internal(slot, (const uint8_t *)(uintptr_t)ptr, len);
}

WASM_EXPORT uint32_t hid_ring_peek_len(uint32_t slot) {
    hid_ring_meta_t *m;
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    m = &g_ring_meta[slot];
    if (m->count == 0U) {
        return 0U;
    }
    return g_ring_len[slot][m->tail];
}

WASM_EXPORT uint32_t hid_ring_peek_byte(uint32_t slot, uint32_t offset) {
    hid_ring_meta_t *m;
    uint32_t len;
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    m = &g_ring_meta[slot];
    if (m->count == 0U) {
        return 0U;
    }
    len = g_ring_len[slot][m->tail];
    if (offset >= len || offset >= HID_MAX_REPORT_BYTES) {
        return 0U;
    }
    return (uint32_t)g_ring_data[slot][m->tail][offset];
}

static uint32_t ring_pop_internal(uint32_t slot, uint8_t *dst, uint32_t max_len) {
    hid_ring_meta_t *m;
    uint32_t idx;
    uint32_t len;
    if (slot >= HID_MAX_COLLECTIONS || !g_tlc[slot].in_use) {
        return 0U;
    }
    m = &g_ring_meta[slot];
    if (m->count == 0U) {
        return 0U;
    }
    idx = m->tail;
    len = g_ring_len[slot][idx];
    if (len > max_len) {
        return 0U;
    }
    hid_copy_bytes(dst, g_ring_data[slot][idx], len);
    g_ring_len[slot][idx] = 0U;
    m->tail = (m->tail + 1U) % m->depth;
    m->count--;
    m->total_popped++;
    return len;
}

WASM_EXPORT uint32_t hid_ring_pop_staging(uint32_t slot) {
    return ring_pop_internal(slot, g_staging, HID_MAX_REPORT_BYTES);
}

WASM_EXPORT uint32_t hid_ring_pop(uint32_t slot, uint32_t dst_ptr, uint32_t max_len) {
    if (dst_ptr == 0U) {
        return 0U;
    }
    return ring_pop_internal(slot, (uint8_t *)(uintptr_t)dst_ptr, max_len);
}

/* ---- 4. Report ID dispatcher (models GetReportIdentifier in write.c / pingpong.c) ---- */

WASM_EXPORT void hid_report_id_clear(void) {
    uint32_t i;
    for (i = 0U; i < HID_MAX_REPORT_IDS; i++) {
        g_report_ids[i].in_use = 0U;
        g_report_ids[i].report_id = 0U;
        g_report_ids[i].collection_mask = 0U;
        g_report_ids[i].input_len = 0U;
        g_report_ids[i].output_len = 0U;
        g_report_ids[i].feature_len = 0U;
    }
}

WASM_EXPORT uint32_t hid_report_id_register(
    uint8_t report_id,
    uint32_t collection_mask,
    uint32_t input_len,
    uint32_t output_len,
    uint32_t feature_len
) {
    uint32_t i;
    uint32_t free_idx = 0xFFFFFFFFU;
    if (input_len > HID_MAX_REPORT_BYTES ||
        output_len > HID_MAX_REPORT_BYTES ||
        feature_len > HID_MAX_REPORT_BYTES) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0U; i < HID_MAX_REPORT_IDS; i++) {
        if (g_report_ids[i].in_use && g_report_ids[i].report_id == report_id) {
            g_report_ids[i].collection_mask |= collection_mask;
            g_report_ids[i].input_len = input_len;
            g_report_ids[i].output_len = output_len;
            g_report_ids[i].feature_len = feature_len;
            return STATUS_SUCCESS;
        }
        if (!g_report_ids[i].in_use && free_idx == 0xFFFFFFFFU) {
            free_idx = i;
        }
    }
    if (free_idx == 0xFFFFFFFFU) {
        return STATUS_NO_MORE_ENTRIES;
    }
    g_report_ids[free_idx].in_use = 1U;
    g_report_ids[free_idx].report_id = report_id;
    g_report_ids[free_idx].collection_mask = collection_mask;
    g_report_ids[free_idx].input_len = input_len;
    g_report_ids[free_idx].output_len = output_len;
    g_report_ids[free_idx].feature_len = feature_len;
    return STATUS_SUCCESS;
}

static int32_t find_report_id_entry(uint8_t report_id) {
    uint32_t i;
    for (i = 0U; i < HID_MAX_REPORT_IDS; i++) {
        if (g_report_ids[i].in_use && g_report_ids[i].report_id == report_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT uint32_t hid_report_id_is_implicit_zero(void) {
    /* Models write.c: fdoExt->deviceDesc.ReportIDs[0].ReportID == 0 */
    if (g_report_ids[0].in_use && g_report_ids[0].report_id == 0U) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t hid_report_id_match_mask(uint8_t report_id) {
    int32_t idx = find_report_id_entry(report_id);
    if (idx < 0) {
        return 0U;
    }
    return g_report_ids[idx].collection_mask;
}

WASM_EXPORT uint32_t hid_report_id_get_input_len(uint8_t report_id) {
    int32_t idx = find_report_id_entry(report_id);
    if (idx < 0) {
        return 0U;
    }
    return g_report_ids[idx].input_len;
}

WASM_EXPORT uint32_t hid_report_id_get_output_len(uint8_t report_id) {
    int32_t idx = find_report_id_entry(report_id);
    if (idx < 0) {
        return 0U;
    }
    return g_report_ids[idx].output_len;
}

WASM_EXPORT uint32_t hid_report_id_get_feature_len(uint8_t report_id) {
    int32_t idx = find_report_id_entry(report_id);
    if (idx < 0) {
        return 0U;
    }
    return g_report_ids[idx].feature_len;
}

/* Dispatch staging buffer report to all matching enabled TLC rings; returns routed mask */
WASM_EXPORT uint32_t hid_report_id_dispatch_staging(uint32_t packet_len) {
    uint8_t report_id;
    int32_t idx;
    uint32_t mask;
    uint32_t routed = 0U;
    uint32_t slot;
    if (packet_len == 0U || packet_len > HID_MAX_REPORT_BYTES) {
        return 0U;
    }
    report_id = g_staging[0];
    idx = find_report_id_entry(report_id);
    if (idx < 0) {
        /* Fallback for single-report devices using implicit report ID 0 */
        idx = find_report_id_entry(0U);
        if (idx < 0) {
            return 0U;
        }
    }
    if (g_report_ids[idx].input_len > 0U && packet_len < g_report_ids[idx].input_len) {
        return 0U;
    }
    mask = g_report_ids[idx].collection_mask;
    for (slot = 0U; slot < HID_MAX_COLLECTIONS; slot++) {
        if ((mask & (1U << slot)) != 0U) {
            if (ring_push_internal(slot, g_staging, packet_len) == STATUS_SUCCESS) {
                routed |= (1U << slot);
            }
        }
    }
    return routed;
}

/* ---- 5. Ping-pong IRP state machine and idle timeout counter ---- */

WASM_EXPORT void hid_pp_reset(void) {
    uint32_t i;
    for (i = 0U; i < HID_MAX_PINGPONGS; i++) {
        g_pp[i].state = HID_PP_IDLE;
        g_pp[i].interlock = PINGPONG_END_READ;
        g_pp[i].completed_count = 0U;
        g_pp[i].cancelled_count = 0U;
        g_pp[i].error_count = 0U;
        g_pp[i].backoff_active = 0U;
    }
    g_pp_count = MIN_PINGPONG_IRPS;
    g_pp_polled = 0U;
    g_device_state = DEVICE_STATE_START_SUCCESS;
    g_outstanding_requests = 0U;
}

WASM_EXPORT uint32_t hid_pp_configure(uint8_t polled_mode, uint32_t num_pingpongs) {
    g_pp_polled = polled_mode ? 1U : 0U;
    if (g_pp_polled) {
        /* Matches pingpong.c HidpReallocPingPongIrps: polled devices have no ping-pongs */
        g_pp_count = 0U;
        return STATUS_SUCCESS;
    }
    if (num_pingpongs < MIN_PINGPONG_IRPS || num_pingpongs > HID_MAX_PINGPONGS) {
        return STATUS_INVALID_PARAMETER;
    }
    g_pp_count = num_pingpongs;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_pp_is_polled(void) {
    return (uint32_t)g_pp_polled;
}

WASM_EXPORT uint32_t hid_pp_get_count(void) {
    return g_pp_count;
}

WASM_EXPORT uint32_t hid_pp_get_outstanding(void) {
    return g_outstanding_requests;
}

WASM_EXPORT uint32_t hid_pp_set_device_state(uint32_t state) {
    if (state < DEVICE_STATE_INITIALIZED || state > DEVICE_STATE_REMOVED) {
        return STATUS_INVALID_PARAMETER;
    }
    g_device_state = state;
    if (state == DEVICE_STATE_REMOVED) {
        uint32_t i;
        for (i = 0U; i < HID_MAX_PINGPONGS; i++) {
            g_pp[i].state = HID_PP_DEVICE_REMOVED;
            g_pp[i].backoff_active = 0U;
        }
        g_outstanding_requests = 0U;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_pp_get_device_state(void) {
    return g_device_state;
}

WASM_EXPORT uint32_t hid_pp_get_state(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return HID_PP_DEVICE_REMOVED;
    }
    return g_pp[idx].state;
}

WASM_EXPORT uint32_t hid_pp_get_interlock(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return 0U;
    }
    return g_pp[idx].interlock;
}

WASM_EXPORT uint32_t hid_pp_get_completed(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return 0U;
    }
    return g_pp[idx].completed_count;
}

WASM_EXPORT uint32_t hid_pp_get_cancelled(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return 0U;
    }
    return g_pp[idx].cancelled_count;
}

WASM_EXPORT uint32_t hid_pp_get_errors(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return 0U;
    }
    return g_pp[idx].error_count;
}

WASM_EXPORT uint32_t hid_pp_is_backoff(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return 0U;
    }
    return (uint32_t)g_pp[idx].backoff_active;
}

WASM_EXPORT uint32_t hid_pp_submit(uint32_t idx) {
    if (g_pp_polled || idx >= g_pp_count || idx >= HID_MAX_PINGPONGS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_device_state == DEVICE_STATE_REMOVED || g_pp[idx].state == HID_PP_DEVICE_REMOVED) {
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    if (g_pp[idx].state != HID_PP_IDLE) {
        return STATUS_INVALID_PARAMETER;
    }
    g_pp[idx].state = HID_PP_PENDING;
    g_pp[idx].interlock = PINGPONG_START_READ;
    g_pp[idx].backoff_active = 0U;
    g_outstanding_requests++;
    g_idle_elapsed_sec = 0U;
    return STATUS_PENDING;
}

WASM_EXPORT uint32_t hid_pp_complete_begin(uint32_t idx, uint8_t sync_immediate) {
    if (idx >= HID_MAX_PINGPONGS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_pp[idx].state != HID_PP_PENDING) {
        return STATUS_INVALID_PARAMETER;
    }
    g_pp[idx].state = HID_PP_COMPLETING;
    g_pp[idx].interlock = sync_immediate ? PINGPONG_IMMEDIATE_READ : PINGPONG_END_READ;
    if (g_outstanding_requests > 0U) {
        g_outstanding_requests--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_pp_complete_end(uint32_t idx, uint32_t ntstatus) {
    if (idx >= HID_MAX_PINGPONGS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_pp[idx].state != HID_PP_COMPLETING) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_device_state == DEVICE_STATE_REMOVED) {
        g_pp[idx].state = HID_PP_DEVICE_REMOVED;
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    g_pp[idx].state = HID_PP_IDLE;
    g_pp[idx].interlock = PINGPONG_END_READ;
    if (ntstatus == STATUS_SUCCESS) {
        g_pp[idx].completed_count++;
        g_pp[idx].backoff_active = 0U;
        g_idle_elapsed_sec = 0U;
    } else if (ntstatus == STATUS_CANCELLED) {
        g_pp[idx].cancelled_count++;
    } else {
        /* Matches pingpong.c backoff timer trigger on device read error */
        g_pp[idx].error_count++;
        g_pp[idx].backoff_active = 1U;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t hid_pp_cancel(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_pp[idx].state == HID_PP_DEVICE_REMOVED) {
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    if (g_pp[idx].state != HID_PP_PENDING) {
        return STATUS_INVALID_PARAMETER;
    }
    g_pp[idx].state = HID_PP_CANCELLED;
    g_pp[idx].interlock = PINGPONG_END_READ;
    g_pp[idx].cancelled_count++;
    if (g_outstanding_requests > 0U) {
        g_outstanding_requests--;
    }
    return STATUS_CANCELLED;
}

WASM_EXPORT uint32_t hid_pp_rearm(uint32_t idx) {
    if (idx >= HID_MAX_PINGPONGS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_device_state == DEVICE_STATE_REMOVED || g_pp[idx].state == HID_PP_DEVICE_REMOVED) {
        return STATUS_DEVICE_NOT_CONNECTED;
    }
    if (g_pp[idx].state != HID_PP_CANCELLED) {
        return STATUS_INVALID_PARAMETER;
    }
    g_pp[idx].state = HID_PP_IDLE;
    g_pp[idx].interlock = PINGPONG_END_READ;
    return STATUS_SUCCESS;
}

WASM_EXPORT void hid_pp_remove_device(void) {
    (void)hid_pp_set_device_state(DEVICE_STATE_REMOVED);
}

/* Selective-suspend idle timeout counter (idle.c) */

WASM_EXPORT void hid_idle_configure(uint8_t enabled, uint32_t timeout_sec) {
    g_idle_enabled = enabled ? 1U : 0U;
    g_idle_timeout_sec = (timeout_sec == 0U) ? HID_DEFAULT_IDLE_TIME : timeout_sec;
    g_idle_elapsed_sec = 0U;
    g_idle_state = g_idle_enabled ? IDLE_WAITING : IDLE_DISABLED;
}

WASM_EXPORT uint32_t hid_idle_tick(uint32_t seconds) {
    if (!g_idle_enabled || g_idle_state == IDLE_DISABLED || g_idle_state == IDLE_UNINITIALIZED) {
        return g_idle_state;
    }
    g_idle_elapsed_sec += (seconds == 0U) ? HID_IDLE_SCAN_INTERVAL : seconds;
    if (g_idle_elapsed_sec >= g_idle_timeout_sec) {
        g_idle_elapsed_sec = g_idle_timeout_sec;
        g_idle_state = IDLE_IRP_SENT;
    }
    return g_idle_state;
}

WASM_EXPORT void hid_idle_set_busy(void) {
    g_idle_elapsed_sec = 0U;
    if (g_idle_enabled) {
        g_idle_state = IDLE_WAITING;
    }
}

WASM_EXPORT void hid_idle_cancel(void) {
    g_idle_elapsed_sec = 0U;
    if (g_idle_enabled) {
        g_idle_state = IDLE_COMPLETE;
    } else {
        g_idle_state = IDLE_DISABLED;
    }
}

WASM_EXPORT uint32_t hid_idle_get_elapsed(void) {
    return g_idle_elapsed_sec;
}

WASM_EXPORT uint32_t hid_idle_get_timeout(void) {
    return g_idle_timeout_sec;
}

WASM_EXPORT uint32_t hid_idle_get_state(void) {
    return g_idle_state;
}

WASM_EXPORT uint32_t hid_idle_is_expired(void) {
    if (!g_idle_enabled) {
        return 0U;
    }
    return (g_idle_elapsed_sec >= g_idle_timeout_sec) ? 1U : 0U;
}

/* ---- 6. HID IOCTL code classifier (hidclass.h / hidport.h) ---- */

WASM_EXPORT uint32_t hid_ioctl_get_device_type(uint32_t code) {
    return (code >> 16) & 0xFFFFU;
}

WASM_EXPORT uint32_t hid_ioctl_get_access(uint32_t code) {
    return (code >> 14) & 0x3U;
}

WASM_EXPORT uint32_t hid_ioctl_get_function(uint32_t code) {
    return (code >> 2) & 0xFFFU;
}

WASM_EXPORT uint32_t hid_ioctl_get_method(uint32_t code) {
    return code & 0x3U;
}

WASM_EXPORT uint32_t hid_ioctl_classify(uint32_t code) {
    switch (code) {
        case IOCTL_HID_GET_DEVICE_DESCRIPTOR:          return HID_IOCTL_GET_DEVICE_DESCRIPTOR;
        case IOCTL_HID_GET_REPORT_DESCRIPTOR:          return HID_IOCTL_GET_REPORT_DESCRIPTOR;
        case IOCTL_HID_READ_REPORT:                    return HID_IOCTL_READ_REPORT;
        case IOCTL_HID_WRITE_REPORT:                   return HID_IOCTL_WRITE_REPORT;
        case IOCTL_HID_GET_STRING:                     return HID_IOCTL_GET_STRING;
        case IOCTL_HID_ACTIVATE_DEVICE:                return HID_IOCTL_ACTIVATE_DEVICE;
        case IOCTL_HID_DEACTIVATE_DEVICE:              return HID_IOCTL_DEACTIVATE_DEVICE;
        case IOCTL_HID_GET_DEVICE_ATTRIBUTES:          return HID_IOCTL_GET_DEVICE_ATTRIBUTES;
        case IOCTL_HID_SEND_IDLE_NOTIFICATION_REQUEST: return HID_IOCTL_SEND_IDLE_NOTIFICATION_REQUEST;
        case IOCTL_HID_GET_DRIVER_CONFIG:              return HID_IOCTL_GET_DRIVER_CONFIG;
        case IOCTL_HID_SET_DRIVER_CONFIG:              return HID_IOCTL_SET_DRIVER_CONFIG;
        case IOCTL_HID_GET_POLL_FREQUENCY_MSEC:        return HID_IOCTL_GET_POLL_FREQUENCY_MSEC;
        case IOCTL_HID_SET_POLL_FREQUENCY_MSEC:        return HID_IOCTL_SET_POLL_FREQUENCY_MSEC;
        case IOCTL_GET_NUM_DEVICE_INPUT_BUFFERS:       return HID_IOCTL_GET_NUM_INPUT_BUFFERS;
        case IOCTL_SET_NUM_DEVICE_INPUT_BUFFERS:       return HID_IOCTL_SET_NUM_INPUT_BUFFERS;
        case IOCTL_HID_GET_COLLECTION_INFORMATION:     return HID_IOCTL_GET_COLLECTION_INFORMATION;
        case IOCTL_HID_GET_COLLECTION_DESCRIPTOR:      return HID_IOCTL_GET_COLLECTION_DESCRIPTOR;
        case IOCTL_HID_FLUSH_QUEUE:                    return HID_IOCTL_FLUSH_QUEUE;
        case IOCTL_HID_SET_FEATURE:                    return HID_IOCTL_SET_FEATURE;
        case IOCTL_HID_SET_OUTPUT_REPORT:              return HID_IOCTL_SET_OUTPUT_REPORT;
        case IOCTL_HID_GET_FEATURE:                    return HID_IOCTL_GET_FEATURE;
        case IOCTL_GET_PHYSICAL_DESCRIPTOR:            return HID_IOCTL_GET_PHYSICAL_DESCRIPTOR;
        case IOCTL_HID_GET_HARDWARE_ID:                return HID_IOCTL_GET_HARDWARE_ID;
        case IOCTL_HID_GET_INPUT_REPORT:               return HID_IOCTL_GET_INPUT_REPORT;
        case IOCTL_HID_GET_MANUFACTURER_STRING:        return HID_IOCTL_GET_MANUFACTURER_STRING;
        case IOCTL_HID_GET_PRODUCT_STRING:             return HID_IOCTL_GET_PRODUCT_STRING;
        case IOCTL_HID_GET_SERIALNUMBER_STRING:        return HID_IOCTL_GET_SERIALNUMBER_STRING;
        case IOCTL_HID_GET_INDEXED_STRING:             return HID_IOCTL_GET_INDEXED_STRING;
        case IOCTL_HID_GET_MS_GENRE_DESCRIPTOR:        return HID_IOCTL_GET_MS_GENRE_DESCRIPTOR;
        case IOCTL_HID_ENABLE_SECURE_READ:             return HID_IOCTL_ENABLE_SECURE_READ;
        case IOCTL_HID_DISABLE_SECURE_READ:            return HID_IOCTL_DISABLE_SECURE_READ;
        default:                                       return HID_IOCTL_UNKNOWN;
    }
}

WASM_EXPORT uint32_t hid_ioctl_code_for_kind(uint32_t kind) {
    switch (kind) {
        case HID_IOCTL_GET_DEVICE_DESCRIPTOR:          return IOCTL_HID_GET_DEVICE_DESCRIPTOR;
        case HID_IOCTL_GET_REPORT_DESCRIPTOR:          return IOCTL_HID_GET_REPORT_DESCRIPTOR;
        case HID_IOCTL_READ_REPORT:                    return IOCTL_HID_READ_REPORT;
        case HID_IOCTL_WRITE_REPORT:                   return IOCTL_HID_WRITE_REPORT;
        case HID_IOCTL_GET_STRING:                     return IOCTL_HID_GET_STRING;
        case HID_IOCTL_ACTIVATE_DEVICE:                return IOCTL_HID_ACTIVATE_DEVICE;
        case HID_IOCTL_DEACTIVATE_DEVICE:              return IOCTL_HID_DEACTIVATE_DEVICE;
        case HID_IOCTL_GET_DEVICE_ATTRIBUTES:          return IOCTL_HID_GET_DEVICE_ATTRIBUTES;
        case HID_IOCTL_SEND_IDLE_NOTIFICATION_REQUEST: return IOCTL_HID_SEND_IDLE_NOTIFICATION_REQUEST;
        case HID_IOCTL_GET_DRIVER_CONFIG:              return IOCTL_HID_GET_DRIVER_CONFIG;
        case HID_IOCTL_SET_DRIVER_CONFIG:              return IOCTL_HID_SET_DRIVER_CONFIG;
        case HID_IOCTL_GET_POLL_FREQUENCY_MSEC:        return IOCTL_HID_GET_POLL_FREQUENCY_MSEC;
        case HID_IOCTL_SET_POLL_FREQUENCY_MSEC:        return IOCTL_HID_SET_POLL_FREQUENCY_MSEC;
        case HID_IOCTL_GET_NUM_INPUT_BUFFERS:          return IOCTL_GET_NUM_DEVICE_INPUT_BUFFERS;
        case HID_IOCTL_SET_NUM_INPUT_BUFFERS:          return IOCTL_SET_NUM_DEVICE_INPUT_BUFFERS;
        case HID_IOCTL_GET_COLLECTION_INFORMATION:     return IOCTL_HID_GET_COLLECTION_INFORMATION;
        case HID_IOCTL_GET_COLLECTION_DESCRIPTOR:      return IOCTL_HID_GET_COLLECTION_DESCRIPTOR;
        case HID_IOCTL_FLUSH_QUEUE:                    return IOCTL_HID_FLUSH_QUEUE;
        case HID_IOCTL_SET_FEATURE:                    return IOCTL_HID_SET_FEATURE;
        case HID_IOCTL_SET_OUTPUT_REPORT:              return IOCTL_HID_SET_OUTPUT_REPORT;
        case HID_IOCTL_GET_FEATURE:                    return IOCTL_HID_GET_FEATURE;
        case HID_IOCTL_GET_PHYSICAL_DESCRIPTOR:        return IOCTL_GET_PHYSICAL_DESCRIPTOR;
        case HID_IOCTL_GET_HARDWARE_ID:                return IOCTL_HID_GET_HARDWARE_ID;
        case HID_IOCTL_GET_INPUT_REPORT:               return IOCTL_HID_GET_INPUT_REPORT;
        case HID_IOCTL_GET_MANUFACTURER_STRING:        return IOCTL_HID_GET_MANUFACTURER_STRING;
        case HID_IOCTL_GET_PRODUCT_STRING:             return IOCTL_HID_GET_PRODUCT_STRING;
        case HID_IOCTL_GET_SERIALNUMBER_STRING:        return IOCTL_HID_GET_SERIALNUMBER_STRING;
        case HID_IOCTL_GET_INDEXED_STRING:             return IOCTL_HID_GET_INDEXED_STRING;
        case HID_IOCTL_GET_MS_GENRE_DESCRIPTOR:        return IOCTL_HID_GET_MS_GENRE_DESCRIPTOR;
        case HID_IOCTL_ENABLE_SECURE_READ:             return IOCTL_HID_ENABLE_SECURE_READ;
        case HID_IOCTL_DISABLE_SECURE_READ:            return IOCTL_HID_DISABLE_SECURE_READ;
        default:                                       return 0U;
    }
}

WASM_EXPORT uint32_t hid_ioctl_is_internal(uint32_t code) {
    uint32_t k = hid_ioctl_classify(code);
    return (k >= HID_IOCTL_GET_DEVICE_DESCRIPTOR && k <= HID_IOCTL_SEND_IDLE_NOTIFICATION_REQUEST) ? 1U : 0U;
}

WASM_EXPORT uint32_t hid_ioctl_is_upper_edge(uint32_t code) {
    uint32_t k = hid_ioctl_classify(code);
    return (k >= HID_IOCTL_GET_DRIVER_CONFIG && k <= HID_IOCTL_DISABLE_SECURE_READ) ? 1U : 0U;
}
