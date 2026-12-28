/*
 * NT 5.1 (Windows XP SP1) USB Port Miniport Driver (usbport.sys /
 * drivers/wdm/usb/hcd/usbport) bandwidth budget, URB validation,
 * USBD_STATUS classification, endpoint polling interval normalization,
 * and periodic schedule slot allocator ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/usb/hcd/usbport/usbport.h:
 *       USBPORT_MAX_INTEP_POLLING_INTERVAL (32),
 *       TotalBusBandwidth (12000 for USB 1.1, 400000 comment for USB 2.0),
 *       BandwidthTable[32], AllocedInterruptBW[6], AllocedIsoBW,
 *       USBD_STATUS_NOT_SET (0xFFFFFFFF)
 *   - drivers/wdm/usb/hcd/usbport/usbport.c:
 *       BandwidthTable initialization (TotalBusBandwidth - TotalBusBandwidth/10),
 *       USBPORT_CalculateUsbBandwidth (USB_ISO_OVERHEAD_BYTES=9,
 *         USB_INTERRUPT_OVERHEAD_BYTES=13, bitstuff 7/6, LowSpeed * 8),
 *       USBPORT_UpdateAllocatedBw (max/min allocated bandwidth tracking),
 *       USBPORT_AllocateBandwidthUSB11 (32-slot binary tree best-fit offset),
 *       USBPORT_FreeBandwidthUSB11
 *   - drivers/wdm/usb/hcd/usbport/device.c:
 *       MaxTransferSize defaults (Bulk 64K, Isoch 0x01000000),
 *       bInterval -> Period normalization (HS 2^(bInterval-1) clamped 1..32,
 *         FS/LS greatest power-of-2 <= bInterval, LS minimum 8)
 *   - drivers/wdm/usb/hcd/usbport/urb.c:
 *       URB_FUNCTION_LAST (URB_FUNCTION_SYNC_CLEAR_STALL = 0x31),
 *       UrbDispatchTable[] validation in USBPORT_ProcessURB
 *   - drivers/wdm/usb/hcd/usbport/status.c:
 *       USBPORT_SetUSBDError (USBD_STATUS -> NTSTATUS mapping),
 *       USBPORT_MiniportStatus_TO_USBDStatus
 *   - public/ddk/inc/wdm/usb.h:
 *       URB_FUNCTION_* (0x0000..0x0031),
 *       USBD_SUCCESS / USBD_PENDING / USBD_ERROR macros,
 *       USBD_STATUS_* constants
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants matching NT 5.1 usbport.h / usbport.c / usb.h ---- */

/* Endpoint transfer types (USB bmAttributes & 0x03) */
#define USB_EP_TYPE_CONTROL     0U
#define USB_EP_TYPE_ISOCH       1U
#define USB_EP_TYPE_BULK        2U
#define USB_EP_TYPE_INTERRUPT   3U

/* Device speeds */
#define USB_SPEED_LOW           0U
#define USB_SPEED_FULL          1U
#define USB_SPEED_HIGH          2U

/* usbport.c:1582-1583 */
#define USB_ISO_OVERHEAD_BYTES       9U
#define USB_INTERRUPT_OVERHEAD_BYTES 13U

/* USB 2.0 spec 5.11.3 HS periodic protocol overhead bytes (excl. payload) */
#define USB2_HS_ISO_OVERHEAD_BYTES       38U
#define USB2_HS_INTERRUPT_OVERHEAD_BYTES 55U

/* usbport.h:179 */
#define USBPORT_MAX_INTEP_POLLING_INTERVAL 32U
#define USBPORT_HS_MICROFRAMES_PER_FRAME   8U

/* usbport.h:951-954 */
#define USB11_TOTAL_BUS_BANDWIDTH      12000U
#define USB11_PERIODIC_BUDGET_90       10800U  /* Total - Total/10 (usbport.c:772) */
#define USB11_PERIODIC_BUDGET_80       9600U   /* 80% reserved limit */
#define USB20_HS_TOTAL_BITS_PER_UF     60000U  /* 480 Mbps / 8000 uf/s */
#define USB20_HS_PERIODIC_BUDGET_80    48000U  /* 80% of 60000 bits/uframe */

/* Invalid slot sentinel */
#define USBPORT_INVALID_OFFSET         0xFFFFFFFFU

/* URB function codes (public/ddk/inc/wdm/usb.h:125-177, urb.c:111) */
#define URB_FUNCTION_SELECT_CONFIGURATION            0x0000U
#define URB_FUNCTION_SELECT_INTERFACE                0x0001U
#define URB_FUNCTION_ABORT_PIPE                      0x0002U
#define URB_FUNCTION_TAKE_FRAME_LENGTH_CONTROL       0x0003U
#define URB_FUNCTION_RELEASE_FRAME_LENGTH_CONTROL    0x0004U
#define URB_FUNCTION_GET_FRAME_LENGTH                0x0005U
#define URB_FUNCTION_SET_FRAME_LENGTH                0x0006U
#define URB_FUNCTION_GET_CURRENT_FRAME_NUMBER        0x0007U
#define URB_FUNCTION_CONTROL_TRANSFER                0x0008U
#define URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER      0x0009U
#define URB_FUNCTION_ISOCH_TRANSFER                  0x000AU
#define URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE      0x000BU
#define URB_FUNCTION_SET_DESCRIPTOR_TO_DEVICE        0x000CU
#define URB_FUNCTION_SET_FEATURE_TO_DEVICE           0x000DU
#define URB_FUNCTION_SET_FEATURE_TO_INTERFACE        0x000EU
#define URB_FUNCTION_SET_FEATURE_TO_ENDPOINT         0x000FU
#define URB_FUNCTION_CLEAR_FEATURE_TO_DEVICE         0x0010U
#define URB_FUNCTION_CLEAR_FEATURE_TO_INTERFACE      0x0011U
#define URB_FUNCTION_CLEAR_FEATURE_TO_ENDPOINT       0x0012U
#define URB_FUNCTION_GET_STATUS_FROM_DEVICE          0x0013U
#define URB_FUNCTION_GET_STATUS_FROM_INTERFACE       0x0014U
#define URB_FUNCTION_GET_STATUS_FROM_ENDPOINT        0x0015U
#define URB_FUNCTION_RESERVED_0X0016                 0x0016U
#define URB_FUNCTION_VENDOR_DEVICE                   0x0017U
#define URB_FUNCTION_VENDOR_INTERFACE                0x0018U
#define URB_FUNCTION_VENDOR_ENDPOINT                 0x0019U
#define URB_FUNCTION_CLASS_DEVICE                    0x001AU
#define URB_FUNCTION_CLASS_INTERFACE                 0x001BU
#define URB_FUNCTION_CLASS_ENDPOINT                  0x001CU
#define URB_FUNCTION_RESERVE_0X001D                  0x001DU
#define URB_FUNCTION_SYNC_RESET_PIPE_AND_CLEAR_STALL 0x001EU
#define URB_FUNCTION_CLASS_OTHER                     0x001FU
#define URB_FUNCTION_VENDOR_OTHER                    0x0020U
#define URB_FUNCTION_GET_STATUS_FROM_OTHER           0x0021U
#define URB_FUNCTION_CLEAR_FEATURE_TO_OTHER          0x0022U
#define URB_FUNCTION_SET_FEATURE_TO_OTHER            0x0023U
#define URB_FUNCTION_GET_DESCRIPTOR_FROM_ENDPOINT    0x0024U
#define URB_FUNCTION_SET_DESCRIPTOR_TO_ENDPOINT      0x0025U
#define URB_FUNCTION_GET_CONFIGURATION               0x0026U
#define URB_FUNCTION_GET_INTERFACE                   0x0027U
#define URB_FUNCTION_GET_DESCRIPTOR_FROM_INTERFACE   0x0028U
#define URB_FUNCTION_SET_DESCRIPTOR_TO_INTERFACE     0x0029U
#define URB_FUNCTION_GET_MS_FEATURE_DESCRIPTOR       0x002AU
#define URB_FUNCTION_RESERVE_0X002B                  0x002BU
#define URB_FUNCTION_RESERVE_0X002C                  0x002CU
#define URB_FUNCTION_RESERVE_0X002D                  0x002DU
#define URB_FUNCTION_RESERVE_0X002E                  0x002EU
#define URB_FUNCTION_RESERVE_0X002F                  0x002FU
#define URB_FUNCTION_SYNC_RESET_PIPE                 0x0030U
#define URB_FUNCTION_SYNC_CLEAR_STALL                0x0031U
#define URB_FUNCTION_LAST                            URB_FUNCTION_SYNC_CLEAR_STALL

/* URB function categories */
#define URB_CAT_INVALID        0U
#define URB_CAT_CONFIG         1U
#define URB_CAT_PIPE           2U
#define URB_CAT_FRAME          3U
#define URB_CAT_TRANSFER       4U
#define URB_CAT_DESCRIPTOR     5U
#define URB_CAT_FEATURE_STATUS 6U
#define URB_CAT_VENDOR_CLASS   7U

/* USBD_STATUS codes (public/ddk/inc/wdm/usb.h:308-453) */
#define USBD_STATUS_SUCCESS                  0x00000000U
#define USBD_STATUS_PENDING                  0x40000000U
#define USBD_STATUS_CRC                      0xC0000001U
#define USBD_STATUS_BTSTUFF                  0xC0000002U
#define USBD_STATUS_DATA_TOGGLE_MISMATCH     0xC0000003U
#define USBD_STATUS_STALL_PID                0xC0000004U
#define USBD_STATUS_DEV_NOT_RESPONDING       0xC0000005U
#define USBD_STATUS_PID_CHECK_FAILURE        0xC0000006U
#define USBD_STATUS_UNEXPECTED_PID           0xC0000007U
#define USBD_STATUS_DATA_OVERRUN             0xC0000008U
#define USBD_STATUS_DATA_UNDERRUN            0xC0000009U
#define USBD_STATUS_BUFFER_OVERRUN           0xC000000CU
#define USBD_STATUS_BUFFER_UNDERRUN          0xC000000DU
#define USBD_STATUS_NOT_ACCESSED             0xC000000FU
#define USBD_STATUS_FIFO                     0xC0000010U
#define USBD_STATUS_XACT_ERROR               0xC0000011U
#define USBD_STATUS_BABBLE_DETECTED          0xC0000012U
#define USBD_STATUS_DATA_BUFFER_ERROR        0xC0000013U
#define USBD_STATUS_ENDPOINT_HALTED          0xC0000030U
#define USBD_STATUS_INVALID_URB_FUNCTION     0x80000200U
#define USBD_STATUS_INVALID_PARAMETER        0x80000300U
#define USBD_STATUS_ERROR_BUSY               0x80000400U
#define USBD_STATUS_INVALID_PIPE_HANDLE      0x80000600U
#define USBD_STATUS_NO_BANDWIDTH             0x80000700U
#define USBD_STATUS_INTERNAL_HC_ERROR        0x80000800U
#define USBD_STATUS_ERROR_SHORT_TRANSFER     0x80000900U
#define USBD_STATUS_BAD_START_FRAME          0xC0000A00U
#define USBD_STATUS_NOT_SUPPORTED            0xC0000E00U
#define USBD_STATUS_INSUFFICIENT_RESOURCES   0xC0001000U
#define USBD_STATUS_DEVICE_GONE              0xC0007000U
#define USBD_STATUS_STATUS_NOT_MAPPED        0xC0008000U
#define USBD_STATUS_CANCELED                 0xC0010000U

/* USBD_STATUS classes */
#define USBD_CLASS_SUCCESS 0U
#define USBD_CLASS_PENDING 1U
#define USBD_CLASS_ERROR   2U

/* NTSTATUS subset returned by USBPORT_SetUSBDError (status.c:58-84) */
#define NT_STATUS_SUCCESS                0x00000000U
#define NT_STATUS_UNSUCCESSFUL           0xC0000001U
#define NT_STATUS_INVALID_PARAMETER      0xC000000DU
#define NT_STATUS_INSUFFICIENT_RESOURCES 0xC000009AU
#define NT_STATUS_NOT_SUPPORTED          0xC00000BBU
#define NT_STATUS_DEVICE_NOT_CONNECTED   0xC000009DU
#define NT_STATUS_CANCELLED              0xC0000120U

/* USB_MINIPORT_STATUS codes (status.c:89-135) */
#define USBMP_STATUS_SUCCESS       0U
#define USBMP_STATUS_BUSY          1U
#define USBMP_STATUS_NO_RESOURCES  2U
#define USBMP_STATUS_NO_BANDWIDTH  3U
#define USBMP_STATUS_NOT_SUPPORTED 4U

/* Minimum x86 URB header size (struct _URB_HEADER = 16 bytes) */
#define URB_HEADER_MIN_LEN 16U

/* ---- Static periodic schedule state ---- */

static uint32_t g_fs_total_bw = USB11_TOTAL_BUS_BANDWIDTH;
static uint32_t g_fs_bw_table[USBPORT_MAX_INTEP_POLLING_INTERVAL];
static uint32_t g_fs_alloced_int_bw[6];
static uint32_t g_fs_alloced_iso_bw = 0U;
static uint32_t g_fs_max_alloced_bw = 0U;
static uint32_t g_fs_min_alloced_bw = 0U;
static uint32_t g_fs_initialized = 0U;

static uint32_t g_hs_uf_budget = USB20_HS_PERIODIC_BUDGET_80;
static uint32_t g_hs_uf_table[USBPORT_HS_MICROFRAMES_PER_FRAME];
static uint32_t g_hs_initialized = 0U;

/* ---- Internal helpers ---- */

static uint32_t usbport_log2_pow2(uint32_t val) {
    uint32_t bit = 0U;
    while (bit < 6U && (val & (1U << bit)) == 0U) {
        bit++;
    }
    return bit;
}

/* USBPORT_UpdateAllocatedBw (usbport.c:1653-1695) */
static void usbport_update_allocated_bw(void) {
    uint32_t i;
    uint32_t max_bw = 0U;
    uint32_t min_bw = g_fs_total_bw;

    for (i = 0U; i < USBPORT_MAX_INTEP_POLLING_INTERVAL; i++) {
        uint32_t alloced = 0U;
        if (g_fs_total_bw > g_fs_bw_table[i]) {
            alloced = g_fs_total_bw - g_fs_bw_table[i];
        }
        if (alloced > max_bw) {
            max_bw = alloced;
        }
        if (alloced < min_bw) {
            min_bw = alloced;
        }
    }

    g_fs_max_alloced_bw = max_bw;
    g_fs_min_alloced_bw = (min_bw == g_fs_total_bw) ? 0U : min_bw;
}

static void usbport_ensure_fs_init(void) {
    uint32_t i;
    uint32_t avail;
    if (g_fs_initialized) {
        return;
    }
    g_fs_total_bw = USB11_TOTAL_BUS_BANDWIDTH;
    avail = g_fs_total_bw - (g_fs_total_bw / 10U); /* 10800 */
    for (i = 0U; i < USBPORT_MAX_INTEP_POLLING_INTERVAL; i++) {
        g_fs_bw_table[i] = avail;
    }
    for (i = 0U; i < 6U; i++) {
        g_fs_alloced_int_bw[i] = 0U;
    }
    g_fs_alloced_iso_bw = 0U;
    g_fs_initialized = 1U;
    usbport_update_allocated_bw();
}

static void usbport_ensure_hs_init(void) {
    uint32_t i;
    if (g_hs_initialized) {
        return;
    }
    g_hs_uf_budget = USB20_HS_PERIODIC_BUDGET_80;
    for (i = 0U; i < USBPORT_HS_MICROFRAMES_PER_FRAME; i++) {
        g_hs_uf_table[i] = g_hs_uf_budget;
    }
    g_hs_initialized = 1U;
}

/* ---- 1. Bandwidth calculation (usbport.c:1559-1648, usbport.h:951) ---- */

WASM_EXPORT uint32_t usbport_bytes_to_bit_times(
    uint32_t payload_bytes,
    uint32_t overhead_bytes,
    uint8_t is_low_speed
) {
    uint32_t bw = ((overhead_bytes + payload_bytes) * 8U * 7U) / 6U;
    if (is_low_speed) {
        bw *= 8U;
    }
    return bw;
}

/* Exact port of USBPORT_CalculateUsbBandwidth (usbport.c:1559-1648).
 * Returns bit-times per ms (0 for Control/Bulk). */
WASM_EXPORT uint32_t usbport_calculate_usb_bandwidth(
    uint8_t transfer_type,
    uint8_t device_speed,
    uint32_t max_packet_size
) {
    uint32_t overhead = 0U;
    uint32_t bw;

    switch (transfer_type & 0x03U) {
    case USB_EP_TYPE_CONTROL:
    case USB_EP_TYPE_BULK:
        return 0U;
    case USB_EP_TYPE_ISOCH:
        overhead = USB_ISO_OVERHEAD_BYTES;
        break;
    case USB_EP_TYPE_INTERRUPT:
        overhead = USB_INTERRUPT_OVERHEAD_BYTES;
        break;
    default:
        return 0U;
    }

    if (device_speed == USB_SPEED_HIGH) {
        uint32_t hs_overhead = ((transfer_type & 0x03U) == USB_EP_TYPE_ISOCH)
            ? USB2_HS_ISO_OVERHEAD_BYTES
            : USB2_HS_INTERRUPT_OVERHEAD_BYTES;
        return usbport_bytes_to_bit_times(max_packet_size, hs_overhead, 0U);
    }

    bw = ((overhead + max_packet_size) * 8U * 7U) / 6U;
    if (device_speed == USB_SPEED_LOW) {
        bw *= 8U;
    }
    return bw;
}

/* High-speed microframe bandwidth with high-bandwidth multiplier (1..3). */
WASM_EXPORT uint32_t usbport_calculate_hs_bandwidth(
    uint8_t transfer_type,
    uint32_t max_packet_size,
    uint8_t mult
) {
    uint32_t t = transfer_type & 0x03U;
    uint32_t hs_overhead;
    uint32_t m = mult;

    if (t == USB_EP_TYPE_CONTROL || t == USB_EP_TYPE_BULK) {
        return 0U;
    }
    if (m < 1U) {
        m = 1U;
    } else if (m > 3U) {
        m = 3U;
    }
    hs_overhead = (t == USB_EP_TYPE_ISOCH)
        ? USB2_HS_ISO_OVERHEAD_BYTES
        : USB2_HS_INTERRUPT_OVERHEAD_BYTES;
    return usbport_bytes_to_bit_times(max_packet_size * m, hs_overhead * m, 0U);
}

/* Returns periodic bus budget in bits/ms for USB 1.1:
 * reserve_mode == 0 -> 10800 (NT 5.1 usbport.c 90% limit, 10% reserved)
 * reserve_mode != 0 -> 9600 (80% limit, 20% reserved). */
WASM_EXPORT uint32_t usbport_fs_periodic_budget(uint8_t reserve_mode) {
    return reserve_mode ? USB11_PERIODIC_BUDGET_80 : USB11_PERIODIC_BUDGET_90;
}

WASM_EXPORT uint32_t usbport_hs_periodic_budget_uf(void) {
    return USB20_HS_PERIODIC_BUDGET_80;
}

/* ---- 2. URB function classifier & header validator (urb.c, usb.h) ---- */

WASM_EXPORT uint32_t usbport_urb_is_valid_function(uint32_t function) {
    if (function > URB_FUNCTION_LAST) {
        return 0U;
    }
    if (function == URB_FUNCTION_RESERVED_0X0016 ||
        function == URB_FUNCTION_RESERVE_0X001D ||
        (function >= URB_FUNCTION_RESERVE_0X002B &&
         function <= URB_FUNCTION_RESERVE_0X002F)) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t usbport_classify_urb_function(uint32_t function) {
    if (!usbport_urb_is_valid_function(function)) {
        return URB_CAT_INVALID;
    }
    switch (function) {
    case URB_FUNCTION_SELECT_CONFIGURATION:
    case URB_FUNCTION_SELECT_INTERFACE:
    case URB_FUNCTION_GET_CONFIGURATION:
    case URB_FUNCTION_GET_INTERFACE:
        return URB_CAT_CONFIG;
    case URB_FUNCTION_ABORT_PIPE:
    case URB_FUNCTION_SYNC_RESET_PIPE_AND_CLEAR_STALL:
    case URB_FUNCTION_SYNC_RESET_PIPE:
    case URB_FUNCTION_SYNC_CLEAR_STALL:
        return URB_CAT_PIPE;
    case URB_FUNCTION_TAKE_FRAME_LENGTH_CONTROL:
    case URB_FUNCTION_RELEASE_FRAME_LENGTH_CONTROL:
    case URB_FUNCTION_GET_FRAME_LENGTH:
    case URB_FUNCTION_SET_FRAME_LENGTH:
    case URB_FUNCTION_GET_CURRENT_FRAME_NUMBER:
        return URB_CAT_FRAME;
    case URB_FUNCTION_CONTROL_TRANSFER:
    case URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER:
    case URB_FUNCTION_ISOCH_TRANSFER:
        return URB_CAT_TRANSFER;
    case URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE:
    case URB_FUNCTION_SET_DESCRIPTOR_TO_DEVICE:
    case URB_FUNCTION_GET_DESCRIPTOR_FROM_ENDPOINT:
    case URB_FUNCTION_SET_DESCRIPTOR_TO_ENDPOINT:
    case URB_FUNCTION_GET_DESCRIPTOR_FROM_INTERFACE:
    case URB_FUNCTION_SET_DESCRIPTOR_TO_INTERFACE:
    case URB_FUNCTION_GET_MS_FEATURE_DESCRIPTOR:
        return URB_CAT_DESCRIPTOR;
    case URB_FUNCTION_SET_FEATURE_TO_DEVICE:
    case URB_FUNCTION_SET_FEATURE_TO_INTERFACE:
    case URB_FUNCTION_SET_FEATURE_TO_ENDPOINT:
    case URB_FUNCTION_CLEAR_FEATURE_TO_DEVICE:
    case URB_FUNCTION_CLEAR_FEATURE_TO_INTERFACE:
    case URB_FUNCTION_CLEAR_FEATURE_TO_ENDPOINT:
    case URB_FUNCTION_GET_STATUS_FROM_DEVICE:
    case URB_FUNCTION_GET_STATUS_FROM_INTERFACE:
    case URB_FUNCTION_GET_STATUS_FROM_ENDPOINT:
    case URB_FUNCTION_GET_STATUS_FROM_OTHER:
    case URB_FUNCTION_CLEAR_FEATURE_TO_OTHER:
    case URB_FUNCTION_SET_FEATURE_TO_OTHER:
        return URB_CAT_FEATURE_STATUS;
    case URB_FUNCTION_VENDOR_DEVICE:
    case URB_FUNCTION_VENDOR_INTERFACE:
    case URB_FUNCTION_VENDOR_ENDPOINT:
    case URB_FUNCTION_CLASS_DEVICE:
    case URB_FUNCTION_CLASS_INTERFACE:
    case URB_FUNCTION_CLASS_ENDPOINT:
    case URB_FUNCTION_CLASS_OTHER:
    case URB_FUNCTION_VENDOR_OTHER:
        return URB_CAT_VENDOR_CLASS;
    default:
        return URB_CAT_INVALID;
    }
}

WASM_EXPORT uint32_t usbport_urb_is_transfer(uint32_t function) {
    return (usbport_classify_urb_function(function) == URB_CAT_TRANSFER) ? 1U : 0U;
}

WASM_EXPORT uint32_t usbport_urb_uses_default_pipe(uint32_t function) {
    uint32_t cat = usbport_classify_urb_function(function);
    if (cat == URB_CAT_DESCRIPTOR ||
        cat == URB_CAT_FEATURE_STATUS ||
        cat == URB_CAT_VENDOR_CLASS ||
        function == URB_FUNCTION_GET_CONFIGURATION ||
        function == URB_FUNCTION_GET_INTERFACE) {
        return 1U;
    }
    return 0U;
}

/* Validates URB header function and length (urb.c:814, urb.c:1111).
 * Expected x86-32 URB sizes come from NT 5.1 public/ddk/inc/wdm/usb.h.
 * Returns USBD_STATUS_SUCCESS, USBD_STATUS_INVALID_URB_FUNCTION, or
 * USBD_STATUS_INVALID_PARAMETER. */
WASM_EXPORT uint32_t usbport_validate_urb_header(
    uint32_t function,
    uint32_t length
) {
    uint32_t expected = 0U;

    if (!usbport_urb_is_valid_function(function)) {
        return USBD_STATUS_INVALID_URB_FUNCTION;
    }
    if (length < URB_HEADER_MIN_LEN) {
        return USBD_STATUS_INVALID_PARAMETER;
    }

    switch (function) {
    case URB_FUNCTION_SELECT_CONFIGURATION:
        /* Variable length; minimum _URB_SELECT_CONFIGURATION header */
        return (length >= 24U) ? USBD_STATUS_SUCCESS : USBD_STATUS_INVALID_PARAMETER;
    case URB_FUNCTION_SELECT_INTERFACE:
        /* Variable length; minimum _URB_SELECT_INTERFACE header */
        return (length >= 20U) ? USBD_STATUS_SUCCESS : USBD_STATUS_INVALID_PARAMETER;
    case URB_FUNCTION_ISOCH_TRANSFER:
        /* Variable length; base _URB_ISOCH_TRANSFER without packets is 72 */
        return (length >= 72U) ? USBD_STATUS_SUCCESS : USBD_STATUS_INVALID_PARAMETER;
    case URB_FUNCTION_ABORT_PIPE:
    case URB_FUNCTION_SYNC_RESET_PIPE_AND_CLEAR_STALL:
    case URB_FUNCTION_SYNC_RESET_PIPE:
    case URB_FUNCTION_SYNC_CLEAR_STALL:
        expected = 20U; /* sizeof(struct _URB_PIPE_REQUEST) */
        break;
    case URB_FUNCTION_TAKE_FRAME_LENGTH_CONTROL:
    case URB_FUNCTION_RELEASE_FRAME_LENGTH_CONTROL:
        expected = 20U; /* sizeof(struct _URB_FRAME_LENGTH_CONTROL) */
        break;
    case URB_FUNCTION_GET_FRAME_LENGTH:
        expected = 24U; /* sizeof(struct _URB_GET_FRAME_LENGTH) */
        break;
    case URB_FUNCTION_SET_FRAME_LENGTH:
        expected = 20U; /* sizeof(struct _URB_SET_FRAME_LENGTH) */
        break;
    case URB_FUNCTION_GET_CURRENT_FRAME_NUMBER:
        expected = 20U; /* sizeof(struct _URB_GET_CURRENT_FRAME_NUMBER) */
        break;
    case URB_FUNCTION_CONTROL_TRANSFER:
        expected = 80U; /* sizeof(struct _URB_CONTROL_TRANSFER) */
        break;
    case URB_FUNCTION_BULK_OR_INTERRUPT_TRANSFER:
        expected = 72U; /* sizeof(struct _URB_BULK_OR_INTERRUPT_TRANSFER) */
        break;
    case URB_FUNCTION_GET_DESCRIPTOR_FROM_DEVICE:
    case URB_FUNCTION_SET_DESCRIPTOR_TO_DEVICE:
    case URB_FUNCTION_GET_DESCRIPTOR_FROM_ENDPOINT:
    case URB_FUNCTION_SET_DESCRIPTOR_TO_ENDPOINT:
    case URB_FUNCTION_GET_DESCRIPTOR_FROM_INTERFACE:
    case URB_FUNCTION_SET_DESCRIPTOR_TO_INTERFACE:
    case URB_FUNCTION_SET_FEATURE_TO_DEVICE:
    case URB_FUNCTION_SET_FEATURE_TO_INTERFACE:
    case URB_FUNCTION_SET_FEATURE_TO_ENDPOINT:
    case URB_FUNCTION_CLEAR_FEATURE_TO_DEVICE:
    case URB_FUNCTION_CLEAR_FEATURE_TO_INTERFACE:
    case URB_FUNCTION_CLEAR_FEATURE_TO_ENDPOINT:
    case URB_FUNCTION_GET_STATUS_FROM_DEVICE:
    case URB_FUNCTION_GET_STATUS_FROM_INTERFACE:
    case URB_FUNCTION_GET_STATUS_FROM_ENDPOINT:
    case URB_FUNCTION_GET_STATUS_FROM_OTHER:
    case URB_FUNCTION_CLEAR_FEATURE_TO_OTHER:
    case URB_FUNCTION_SET_FEATURE_TO_OTHER:
    case URB_FUNCTION_VENDOR_DEVICE:
    case URB_FUNCTION_VENDOR_INTERFACE:
    case URB_FUNCTION_VENDOR_ENDPOINT:
    case URB_FUNCTION_CLASS_DEVICE:
    case URB_FUNCTION_CLASS_INTERFACE:
    case URB_FUNCTION_CLASS_ENDPOINT:
    case URB_FUNCTION_CLASS_OTHER:
    case URB_FUNCTION_VENDOR_OTHER:
    case URB_FUNCTION_GET_CONFIGURATION:
    case URB_FUNCTION_GET_INTERFACE:
    case URB_FUNCTION_GET_MS_FEATURE_DESCRIPTOR:
        /* Control standard/class/vendor request URBs require >= 36 bytes */
        return (length >= 36U) ? USBD_STATUS_SUCCESS : USBD_STATUS_INVALID_PARAMETER;
    default:
        return USBD_STATUS_INVALID_URB_FUNCTION;
    }

    return (length == expected) ? USBD_STATUS_SUCCESS : USBD_STATUS_INVALID_PARAMETER;
}

/* ---- 3. USBD_STATUS classifier & NTSTATUS mapper (usb.h, status.c) ---- */

/* Matches USBD_SUCCESS / USBD_PENDING / USBD_ERROR (usb.h:286-298). */
WASM_EXPORT uint32_t usbport_usbd_status_class(uint32_t status) {
    uint32_t top2 = status >> 30;
    if (top2 == 0U) {
        return USBD_CLASS_SUCCESS;
    }
    if (top2 == 1U) {
        return USBD_CLASS_PENDING;
    }
    return USBD_CLASS_ERROR;
}

WASM_EXPORT uint32_t usbport_usbd_is_success(uint32_t status) {
    return ((int32_t)status >= 0) ? 1U : 0U;
}

WASM_EXPORT uint32_t usbport_usbd_is_pending(uint32_t status) {
    return ((status >> 30) == 1U) ? 1U : 0U;
}

WASM_EXPORT uint32_t usbport_usbd_is_error(uint32_t status) {
    return ((int32_t)status < 0) ? 1U : 0U;
}

WASM_EXPORT uint32_t usbport_usbd_is_halted(uint32_t status) {
    if (status == USBD_STATUS_STALL_PID ||
        status == USBD_STATUS_ENDPOINT_HALTED) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t usbport_usbd_is_data_error(uint32_t status) {
    switch (status) {
    case USBD_STATUS_CRC:
    case USBD_STATUS_BTSTUFF:
    case USBD_STATUS_DATA_TOGGLE_MISMATCH:
    case USBD_STATUS_PID_CHECK_FAILURE:
    case USBD_STATUS_UNEXPECTED_PID:
    case USBD_STATUS_BABBLE_DETECTED:
    case USBD_STATUS_DATA_BUFFER_ERROR:
    case USBD_STATUS_XACT_ERROR:
    case USBD_STATUS_FIFO:
        return 1U;
    default:
        return 0U;
    }
}

/* Exact port of USBPORT_SetUSBDError mapping (status.c:58-84). */
WASM_EXPORT uint32_t usbport_usbd_to_ntstatus(uint32_t usbd_status) {
    switch (usbd_status) {
    case USBD_STATUS_SUCCESS:
        return NT_STATUS_SUCCESS;
    case USBD_STATUS_INSUFFICIENT_RESOURCES:
        return NT_STATUS_INSUFFICIENT_RESOURCES;
    case USBD_STATUS_INVALID_URB_FUNCTION:
    case USBD_STATUS_INVALID_PARAMETER:
    case USBD_STATUS_INVALID_PIPE_HANDLE:
    case USBD_STATUS_BAD_START_FRAME:
        return NT_STATUS_INVALID_PARAMETER;
    case USBD_STATUS_NOT_SUPPORTED:
        return NT_STATUS_NOT_SUPPORTED;
    case USBD_STATUS_DEVICE_GONE:
        return NT_STATUS_DEVICE_NOT_CONNECTED;
    case USBD_STATUS_CANCELED:
        return NT_STATUS_CANCELLED;
    default:
        return NT_STATUS_UNSUCCESSFUL;
    }
}

/* Exact port of USBPORT_MiniportStatus_TO_USBDStatus (status.c:89-135). */
WASM_EXPORT uint32_t usbport_miniport_to_usbd_status(uint32_t mp_status) {
    switch (mp_status) {
    case USBMP_STATUS_SUCCESS:
        return USBD_STATUS_SUCCESS;
    case USBMP_STATUS_NO_RESOURCES:
        return USBD_STATUS_INSUFFICIENT_RESOURCES;
    case USBMP_STATUS_NO_BANDWIDTH:
        return USBD_STATUS_NO_BANDWIDTH;
    case USBMP_STATUS_NOT_SUPPORTED:
        return USBD_STATUS_NOT_SUPPORTED;
    default:
        return USBD_STATUS_INTERNAL_HC_ERROR;
    }
}

/* ---- 4. Endpoint transfer type & interval normalization (device.c) ---- */

WASM_EXPORT uint32_t usbport_normalize_transfer_type(uint8_t bm_attributes) {
    return (uint32_t)(bm_attributes & 0x03U);
}

WASM_EXPORT uint32_t usbport_is_periodic_transfer(uint8_t transfer_type) {
    uint32_t t = transfer_type & 0x03U;
    return (t == USB_EP_TYPE_ISOCH || t == USB_EP_TYPE_INTERRUPT) ? 1U : 0U;
}

/* Exact port of period normalization in device.c:1007-1075.
 * Returns normalized power-of-two period (0 for Control/Bulk, 1 for Isoch,
 * 1..32 microframes for HS Interrupt, 1..32 ms for FS Interrupt,
 * 8..32 ms for LS Interrupt). */
WASM_EXPORT uint32_t usbport_normalize_period(
    uint8_t transfer_type,
    uint8_t device_speed,
    uint8_t b_interval
) {
    uint32_t t = transfer_type & 0x03U;
    uint32_t tmp;
    uint32_t period;

    if (t == USB_EP_TYPE_CONTROL || t == USB_EP_TYPE_BULK) {
        return 0U;
    }
    if (t == USB_EP_TYPE_ISOCH) {
        return 1U;
    }

    if (device_speed == USB_SPEED_HIGH) {
        uint32_t hs_interval = b_interval;
        if (hs_interval) {
            hs_interval--;
        }
        if (hs_interval > 5U) {
            hs_interval = 5U;
        }
        tmp = 1U << hs_interval;
    } else {
        tmp = b_interval;
    }

    period = USBPORT_MAX_INTEP_POLLING_INTERVAL;
    if (tmp != 0U && tmp < USBPORT_MAX_INTEP_POLLING_INTERVAL) {
        if (device_speed == USB_SPEED_LOW && tmp < 8U) {
            period = 8U;
        } else {
            while ((period & tmp) == 0U) {
                period >>= 1;
            }
        }
    }

    return period;
}

/* Default MaxTransferSize from device.c:988-1005. */
WASM_EXPORT uint32_t usbport_max_transfer_size(
    uint8_t transfer_type,
    uint8_t endpoint_address
) {
    switch (transfer_type & 0x03U) {
    case USB_EP_TYPE_CONTROL:
        return ((endpoint_address & 0x0FU) != 0U) ? 65536U : 4096U;
    case USB_EP_TYPE_BULK:
        return 65536U;
    case USB_EP_TYPE_ISOCH:
        return 0x01000000U;
    case USB_EP_TYPE_INTERRUPT:
        return 4096U;
    default:
        return 4096U;
    }
}

/* ---- 5. Periodic schedule slot allocator (usbport.c:1747-2055) ---- */

/* Resets the 32-ms FS/LS interrupt tree bandwidth table.
 * reserve_percent: 10 for NT 5.1 default (10800), 20 for 80% rule (9600). */
WASM_EXPORT void usbport_sched_reset(
    uint32_t total_bus_bw,
    uint32_t reserve_percent
) {
    uint32_t i;
    uint32_t reserved;
    uint32_t avail;

    if (total_bus_bw == 0U) {
        total_bus_bw = USB11_TOTAL_BUS_BANDWIDTH;
    }
    if (reserve_percent > 90U) {
        reserve_percent = 10U;
    }
    reserved = (total_bus_bw * reserve_percent) / 100U;
    avail = (total_bus_bw > reserved) ? (total_bus_bw - reserved) : 0U;

    g_fs_total_bw = total_bus_bw;
    for (i = 0U; i < USBPORT_MAX_INTEP_POLLING_INTERVAL; i++) {
        g_fs_bw_table[i] = avail;
    }
    for (i = 0U; i < 6U; i++) {
        g_fs_alloced_int_bw[i] = 0U;
    }
    g_fs_alloced_iso_bw = 0U;
    g_fs_initialized = 1U;
    usbport_update_allocated_bw();
}

/* Exact best-fit allocation from USBPORT_AllocateBandwidthUSB11
 * (usbport.c:1900-2002). Returns assigned schedule offset (0..period-1)
 * or USBPORT_INVALID_OFFSET (0xFFFFFFFF) if insufficient bandwidth. */
WASM_EXPORT uint32_t usbport_sched_alloc(
    uint8_t transfer_type,
    uint8_t period,
    uint32_t bandwidth
) {
    uint32_t t = transfer_type & 0x03U;
    uint32_t p = period;
    uint32_t best_fit_bw = 0U;
    uint32_t best_offset = USBPORT_INVALID_OFFSET;
    uint32_t offset;
    uint32_t n;
    uint32_t i;

    usbport_ensure_fs_init();

    if (t == USB_EP_TYPE_BULK || t == USB_EP_TYPE_CONTROL) {
        return 0U;
    }
    if (p == 0U || p > USBPORT_MAX_INTEP_POLLING_INTERVAL ||
        (p & (p - 1U)) != 0U) {
        return USBPORT_INVALID_OFFSET;
    }

    n = USBPORT_MAX_INTEP_POLLING_INTERVAL / p;

    for (offset = 0U; offset < p; offset++) {
        uint32_t will_fit = 1U;
        uint32_t min_bw = g_fs_total_bw;

        for (i = 0U; i < n; i++) {
            uint32_t slot = n * offset + i;
            if (g_fs_bw_table[slot] < bandwidth) {
                will_fit = 0U;
                break;
            }
            if (min_bw > g_fs_bw_table[slot]) {
                min_bw = g_fs_bw_table[slot];
            }
        }

        if (will_fit && min_bw > best_fit_bw) {
            best_fit_bw = min_bw;
            best_offset = offset;
        }
    }

    if (best_offset == USBPORT_INVALID_OFFSET) {
        return USBPORT_INVALID_OFFSET;
    }

    for (i = 0U; i < n; i++) {
        g_fs_bw_table[n * best_offset + i] -= bandwidth;
    }

    if (t == USB_EP_TYPE_ISOCH) {
        g_fs_alloced_iso_bw += bandwidth;
    } else {
        uint32_t bit = usbport_log2_pow2(p);
        if (bit < 6U) {
            g_fs_alloced_int_bw[bit] += bandwidth;
        }
    }

    usbport_update_allocated_bw();
    return best_offset;
}

/* Exact release matching USBPORT_FreeBandwidthUSB11 (usbport.c:2006-2055).
 * Returns 1 on success, 0 on invalid arguments. */
WASM_EXPORT uint32_t usbport_sched_free(
    uint8_t transfer_type,
    uint8_t period,
    uint32_t schedule_offset,
    uint32_t bandwidth
) {
    uint32_t t = transfer_type & 0x03U;
    uint32_t p = period;
    uint32_t n;
    uint32_t i;

    usbport_ensure_fs_init();

    if (t == USB_EP_TYPE_BULK || t == USB_EP_TYPE_CONTROL) {
        return 1U;
    }
    if (p == 0U || p > USBPORT_MAX_INTEP_POLLING_INTERVAL ||
        (p & (p - 1U)) != 0U || schedule_offset >= p) {
        return 0U;
    }

    n = USBPORT_MAX_INTEP_POLLING_INTERVAL / p;
    for (i = 0U; i < n; i++) {
        g_fs_bw_table[n * schedule_offset + i] += bandwidth;
    }

    if (t == USB_EP_TYPE_ISOCH) {
        g_fs_alloced_iso_bw = (g_fs_alloced_iso_bw >= bandwidth)
            ? (g_fs_alloced_iso_bw - bandwidth)
            : 0U;
    } else {
        uint32_t bit = usbport_log2_pow2(p);
        if (bit < 6U) {
            g_fs_alloced_int_bw[bit] = (g_fs_alloced_int_bw[bit] >= bandwidth)
                ? (g_fs_alloced_int_bw[bit] - bandwidth)
                : 0U;
        }
    }

    usbport_update_allocated_bw();
    return 1U;
}

WASM_EXPORT uint32_t usbport_sched_remaining_slot(uint8_t slot) {
    usbport_ensure_fs_init();
    if (slot >= USBPORT_MAX_INTEP_POLLING_INTERVAL) {
        return 0U;
    }
    return g_fs_bw_table[slot];
}

WASM_EXPORT uint32_t usbport_sched_max_alloced_bw(void) {
    usbport_ensure_fs_init();
    return g_fs_max_alloced_bw;
}

WASM_EXPORT uint32_t usbport_sched_min_alloced_bw(void) {
    usbport_ensure_fs_init();
    return g_fs_min_alloced_bw;
}

/* ---- 8-microframe High-Speed periodic allocator ---- */

WASM_EXPORT void usbport_sched_hs_reset(uint32_t uf_budget) {
    uint32_t i;
    if (uf_budget == 0U) {
        uf_budget = USB20_HS_PERIODIC_BUDGET_80;
    }
    g_hs_uf_budget = uf_budget;
    for (i = 0U; i < USBPORT_HS_MICROFRAMES_PER_FRAME; i++) {
        g_hs_uf_table[i] = uf_budget;
    }
    g_hs_initialized = 1U;
}

WASM_EXPORT uint32_t usbport_sched_hs_alloc(
    uint8_t period_uf,
    uint32_t bandwidth
) {
    uint32_t p = period_uf;
    uint32_t best_fit_bw = 0U;
    uint32_t best_offset = USBPORT_INVALID_OFFSET;
    uint32_t offset;
    uint32_t uf;

    usbport_ensure_hs_init();

    if (p == 0U || p > USBPORT_HS_MICROFRAMES_PER_FRAME ||
        (p & (p - 1U)) != 0U) {
        return USBPORT_INVALID_OFFSET;
    }

    for (offset = 0U; offset < p; offset++) {
        uint32_t will_fit = 1U;
        uint32_t min_bw = g_hs_uf_budget;

        for (uf = offset; uf < USBPORT_HS_MICROFRAMES_PER_FRAME; uf += p) {
            if (g_hs_uf_table[uf] < bandwidth) {
                will_fit = 0U;
                break;
            }
            if (min_bw > g_hs_uf_table[uf]) {
                min_bw = g_hs_uf_table[uf];
            }
        }

        if (will_fit && min_bw > best_fit_bw) {
            best_fit_bw = min_bw;
            best_offset = offset;
        }
    }

    if (best_offset == USBPORT_INVALID_OFFSET) {
        return USBPORT_INVALID_OFFSET;
    }

    for (uf = best_offset; uf < USBPORT_HS_MICROFRAMES_PER_FRAME; uf += p) {
        g_hs_uf_table[uf] -= bandwidth;
    }

    return best_offset;
}

WASM_EXPORT uint32_t usbport_sched_hs_free(
    uint8_t period_uf,
    uint32_t offset,
    uint32_t bandwidth
) {
    uint32_t p = period_uf;
    uint32_t uf;

    usbport_ensure_hs_init();

    if (p == 0U || p > USBPORT_HS_MICROFRAMES_PER_FRAME ||
        (p & (p - 1U)) != 0U || offset >= p) {
        return 0U;
    }

    for (uf = offset; uf < USBPORT_HS_MICROFRAMES_PER_FRAME; uf += p) {
        g_hs_uf_table[uf] += bandwidth;
    }
    return 1U;
}

WASM_EXPORT uint32_t usbport_sched_hs_remaining(uint8_t uf) {
    usbport_ensure_hs_init();
    if (uf >= USBPORT_HS_MICROFRAMES_PER_FRAME) {
        return 0U;
    }
    return g_hs_uf_table[uf];
}
