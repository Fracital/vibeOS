/*
 * NT 5.1 (Windows XP SP1) USB 2.0 EHCI Miniport Driver (usbehci.sys /
 * drivers/wdm/usb/hcd/miniport/usbehci) core qTD token status decoder,
 * split-transaction TT S-mask/C-mask microframe generator, 5-page qTD
 * buffer-pointer splitter, async schedule QH ring insert/unlink helpers,
 * root hub PORTSC -> RH_PORT_STATUS translator, and FRINDEX rollover
 * tracker ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/usb/hcd/miniport/usbehci/ehci.h:
 *       EHCI_PAGE_SIZE (0x1000), HcInt_* interrupt status bits,
 *       HcInterruptStatusMask (0x3F), PORTSC layout, HW_LINK_POINTER
 *       flags (EHCI_TERMINATE_BIT 0x01, EHCI_DTYPE_QH 0x02,
 *       EHCI_DTYPE_SITD 0x04, EHCI_DTYPE_Mask 0x1E), HcTOK_* PIDs,
 *       HC_QTD_TOKEN layout (bits 0..31), HC_ENDPOINT_CHARACTERSITICS
 *       (HeadOfReclimationList bit 15, EndpointSpeed bits 12..13),
 *       HC_ENDPOINT_CAPABILITIES (InterruptScheduleMask bits 0..7,
 *       SplitCompletionMask bits 8..15), HW_QUEUEHEAD_DESCRIPTOR (80 B).
 *   - drivers/wdm/usb/hcd/miniport/usbehci/usbehci.h:
 *       EHCI_QH_FLAG_IN_SCHEDULE (0x01), EHCI_QH_FLAG_QH_REMOVED (0x02),
 *       EHCI_QH_FLAG_STATIC (0x04), EHCI_QH_FLAG_HIGHSPEED (0x08),
 *       EHCI_QH_FLAG_UPDATING (0x10), USBEHCI_MAX_FRAME (1024).
 *   - drivers/wdm/usb/hcd/miniport/usbehci/async.c:
 *       EHCI_GetErrorFromTD() mapping of HC_QTD_TOKEN error bits to
 *       USBD_STATUS_*, EHCI_InsertQueueHeadInAsyncList(),
 *       EHCI_RemoveQueueHeadFromAsyncList(), EHCI_MapAsyncTransferToTd()
 *       5-page (20 KiB) qTD buffer pointer splitting rules.
 *   - drivers/wdm/usb/hcd/miniport/usbehci/int.c:
 *       EHCI_InterruptService() FRINDEX 32-bit frame counter rollover
 *       tracking and HcInterruptStatusMask filtering.
 *   - drivers/wdm/usb/hcd/miniport/usbehci/roothub.c:
 *       EHCI_RH_GetPortStatus() PORTSC -> RH_PORT_STATUS translation,
 *       LineStatus == 1 low-speed handoff to companion controller (CC),
 *       and emulated connect/reset/suspend change bits.
 *   - drivers/wdm/usb/hcd/usb2lib/usb2lib.c:
 *       ConvertBtoHFrame(), USB2LIB_GetSMASK(), USB2LIB_GetCMASK(),
 *       CMASKS[8] microframe wrap table.
 *   - drivers/wdm/usb/hcd/inc/usbhcdi.h:
 *       RH_PORT_STATUS bit layout (Connected, Enabled, Suspended,
 *       OverCurrent, Reset, PowerOn, LowSpeed, HighSpeed, OwnedByCC,
 *       ConnectChange, EnableChange, SuspendChange, OverCurrentChange,
 *       ResetChange).
 *   - public/ddk/inc/wdm/usb.h:
 *       USBD_STATUS_SUCCESS (0x00000000), USBD_STATUS_STALL_PID
 *       (0xC0000004), USBD_STATUS_XACT_ERROR (0xC0000011),
 *       USBD_STATUS_BABBLE_DETECTED (0xC0000012),
 *       USBD_STATUS_DATA_BUFFER_ERROR (0xC0000013).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (ehci.h, usbehci.h, usb.h, usbhcdi.h) ---- */

#define EHCI_PAGE_SIZE                  0x1000U
#define EHCI_PAGE_MASK                  0xFFFFF000U
#define EHCI_OFFSET_MASK                0x00000FFFU
#define EHCI_MAX_QTD_PAGES              5U
#define EHCI_MAX_QTD_BYTES              (EHCI_MAX_QTD_PAGES * EHCI_PAGE_SIZE)

/* USBSTS / USBINTR interrupt bits (ehci.h:146-153) */
#define HC_INT_USB_INTERRUPT            0x00000001U
#define HC_INT_USB_ERROR                0x00000002U
#define HC_INT_PORT_CHANGE_DETECT       0x00000004U
#define HC_INT_FRAME_LIST_ROLLOVER      0x00000008U
#define HC_INT_HOST_SYSTEM_ERROR        0x00000010U
#define HC_INT_INT_ON_ASYNC_ADVANCE     0x00000020U
#define HC_INTERRUPT_STATUS_MASK        0x0000003FU

/* HW_LINK_POINTER flags (ehci.h:335-339) */
#define EHCI_TERMINATE_BIT              0x00000001U
#define EHCI_DTYPE_QH                   0x00000002U
#define EHCI_DTYPE_SITD                 0x00000004U
#define EHCI_RSVD_MBZ                   0x00000018U
#define EHCI_DTYPE_MASK                 0x0000001EU
#define EHCI_LINK_ADDR_MASK             0xFFFFFFE0U

/* HC_QTD_TOKEN status & field bits (ehci.h:562-581) */
#define QTD_TOKEN_PING_STATE            (1U << 0)
#define QTD_TOKEN_SPLIT_XSTATE          (1U << 1)
#define QTD_TOKEN_MISSED_MICROFRAME     (1U << 2)
#define QTD_TOKEN_XACT_ERR              (1U << 3)
#define QTD_TOKEN_BABBLE_DETECTED       (1U << 4)
#define QTD_TOKEN_DATA_BUFFER_ERROR     (1U << 5)
#define QTD_TOKEN_HALTED                (1U << 6)
#define QTD_TOKEN_ACTIVE                (1U << 7)
#define QTD_TOKEN_STATUS_MASK           0x000000FFU
#define QTD_TOKEN_PID_SHIFT             8U
#define QTD_TOKEN_PID_MASK              0x00000300U
#define QTD_TOKEN_CERR_SHIFT            10U
#define QTD_TOKEN_CERR_MASK             0x00000C00U
#define QTD_TOKEN_CPAGE_SHIFT           12U
#define QTD_TOKEN_CPAGE_MASK            0x00007000U
#define QTD_TOKEN_IOC                   (1U << 15)
#define QTD_TOKEN_BYTES_SHIFT           16U
#define QTD_TOKEN_BYTES_MASK            0x7FFF0000U
#define QTD_TOKEN_DATA_TOGGLE           (1U << 31)

/* HC_QTD_TOKEN.Pid values (ehci.h:540-543) */
#define HC_TOK_OUT                      0U
#define HC_TOK_IN                       1U
#define HC_TOK_SETUP                    2U
#define HC_TOK_RESERVED                 3U

/* HC_ENDPOINT_CHARACTERSITICS bits (ehci.h:660-677) */
#define HC_EPCHAR_FULL_SPEED            0U
#define HC_EPCHAR_LOW_SPEED             1U
#define HC_EPCHAR_HIGH_SPEED            2U
#define HC_EPCHAR_RESERVED              3U
#define HC_EPCHAR_HEAD_OF_RECLAMATION   (1U << 15)

/* HCD_QUEUEHEAD_DESCRIPTOR.QhFlags (usbehci.h:146-150) */
#define EHCI_QH_FLAG_IN_SCHEDULE        0x00000001U
#define EHCI_QH_FLAG_QH_REMOVED         0x00000002U
#define EHCI_QH_FLAG_STATIC             0x00000004U
#define EHCI_QH_FLAG_HIGHSPEED          0x00000008U
#define EHCI_QH_FLAG_UPDATING           0x00000010U

/* USBD_STATUS codes (public/ddk/inc/wdm/usb.h:308-339) */
#define USBD_STATUS_SUCCESS             0x00000000U
#define USBD_STATUS_PENDING             0x40000000U
#define USBD_STATUS_STALL_PID           0xC0000004U
#define USBD_STATUS_XACT_ERROR          0xC0000011U
#define USBD_STATUS_BABBLE_DETECTED     0xC0000012U
#define USBD_STATUS_DATA_BUFFER_ERROR   0xC0000013U

/* PORTSC register bits (ehci.h:240-272) */
#define PORTSC_CONNECT                  (1U << 0)
#define PORTSC_CONNECT_CHANGE           (1U << 1)
#define PORTSC_ENABLE                   (1U << 2)
#define PORTSC_ENABLE_CHANGE            (1U << 3)
#define PORTSC_OVERCURRENT_ACTIVE       (1U << 4)
#define PORTSC_OVERCURRENT_CHANGE       (1U << 5)
#define PORTSC_FORCE_RESUME             (1U << 6)
#define PORTSC_SUSPEND                  (1U << 7)
#define PORTSC_RESET                    (1U << 8)
#define PORTSC_HIGH_SPEED               (1U << 9)
#define PORTSC_LINE_STATUS_SHIFT        10U
#define PORTSC_LINE_STATUS_MASK         (3U << 10)
#define PORTSC_PORT_POWER               (1U << 12)
#define PORTSC_OWNED_BY_CC              (1U << 13)

/* RH_PORT_STATUS bits (usbhcdi.h:1619-1654) */
#define RH_PORT_CONNECTED               (1U << 0)
#define RH_PORT_ENABLED                 (1U << 1)
#define RH_PORT_SUSPENDED               (1U << 2)
#define RH_PORT_OVERCURRENT             (1U << 3)
#define RH_PORT_RESET                   (1U << 4)
#define RH_PORT_POWER_ON                (1U << 8)
#define RH_PORT_LOW_SPEED               (1U << 9)
#define RH_PORT_HIGH_SPEED              (1U << 10)
#define RH_PORT_OWNED_BY_CC             (1U << 15)
#define RH_PORT_CONNECT_CHANGE          (1U << 16)
#define RH_PORT_ENABLE_CHANGE           (1U << 17)
#define RH_PORT_SUSPEND_CHANGE          (1U << 18)
#define RH_PORT_OVERCURRENT_CHANGE      (1U << 19)
#define RH_PORT_RESET_CHANGE            (1U << 20)

/* Split-transaction constants (usb2lib.c:584-594) */
#define EHCI_UFRAMES_PER_FRAME          8U
#define EHCI_FS_BYTES_PER_UFRAME        188U
#define EHCI_LS_BYTES_PER_UFRAME        23U
#define EHCI_EP_TYPE_CONTROL            0U
#define EHCI_EP_TYPE_ISO                1U
#define EHCI_EP_TYPE_BULK               2U
#define EHCI_EP_TYPE_INTERRUPT          3U
#define EHCI_DIR_OUT                    0U
#define EHCI_DIR_IN                     1U

/* Async QH ring static pool */
#define MAX_ASYNC_QHS                   32U
#define QH_POOL_BASE_PHYS               0x00100000U
#define QH_PHYS_STRIDE                  0x000000A0U  /* 160 B (HCD_QUEUEHEAD_DESCRIPTOR) */

/* qTD splitter output static buffer */
#define MAX_SPLIT_QTDS                  16U

/* Root hub max ports (HCSPARAMS NumberOfPorts is 4 bits -> 1..15) */
#define MAX_RH_PORTS                    15U

/* ---- Static zero helper (avoids memset import) ---- */

static void ehci_zero_u32(uint32_t *buf, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        buf[i] = 0U;
    }
}

static void ehci_zero_u8(uint8_t *buf, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        buf[i] = 0U;
    }
}

/* ---- 1. HC_QTD_TOKEN status decoder (async.c:1444-1498) ---- */

/*
 * Exact match for EHCI_GetErrorFromTD() in async.c.
 * Priority order from NT 5.1 source:
 *   1. XactErr         -> USBD_STATUS_XACT_ERROR (0xC0000011)
 *   2. BabbleDetected  -> USBD_STATUS_BABBLE_DETECTED (0xC0000012)
 *   3. DataBufferError -> USBD_STATUS_DATA_BUFFER_ERROR (0xC0000013)
 *   4. MissedMicroFrame-> USBD_STATUS_XACT_ERROR (0xC0000011)
 *   5. Halted (no err) -> USBD_STATUS_STALL_PID (0xC0000004)
 * If Active is set and Halted is clear, returns USBD_STATUS_PENDING.
 * If neither Active nor Halted is set, returns USBD_STATUS_SUCCESS.
 */
WASM_EXPORT uint32_t ehci_decode_qtd_token(uint32_t token) {
    if ((token & QTD_TOKEN_HALTED) == 0U) {
        if ((token & QTD_TOKEN_ACTIVE) != 0U) {
            return USBD_STATUS_PENDING;
        }
        return USBD_STATUS_SUCCESS;
    }
    if ((token & QTD_TOKEN_XACT_ERR) != 0U) {
        return USBD_STATUS_XACT_ERROR;
    }
    if ((token & QTD_TOKEN_BABBLE_DETECTED) != 0U) {
        return USBD_STATUS_BABBLE_DETECTED;
    }
    if ((token & QTD_TOKEN_DATA_BUFFER_ERROR) != 0U) {
        return USBD_STATUS_DATA_BUFFER_ERROR;
    }
    if ((token & QTD_TOKEN_MISSED_MICROFRAME) != 0U) {
        return USBD_STATUS_XACT_ERROR;
    }
    return USBD_STATUS_STALL_PID;
}

/* Pack token status summary flags + fields into static buffer for inspection. */
static uint32_t g_qtd_info[16];

WASM_EXPORT uint32_t ehci_inspect_qtd_token(uint32_t token) {
    g_qtd_info[0] = token & QTD_TOKEN_STATUS_MASK;
    g_qtd_info[1] = (token & QTD_TOKEN_ACTIVE) ? 1U : 0U;
    g_qtd_info[2] = (token & QTD_TOKEN_HALTED) ? 1U : 0U;
    g_qtd_info[3] = (token & QTD_TOKEN_DATA_BUFFER_ERROR) ? 1U : 0U;
    g_qtd_info[4] = (token & QTD_TOKEN_BABBLE_DETECTED) ? 1U : 0U;
    g_qtd_info[5] = (token & QTD_TOKEN_XACT_ERR) ? 1U : 0U;
    g_qtd_info[6] = (token & QTD_TOKEN_MISSED_MICROFRAME) ? 1U : 0U;
    g_qtd_info[7] = (token & QTD_TOKEN_SPLIT_XSTATE) ? 1U : 0U;
    g_qtd_info[8] = (token & QTD_TOKEN_PING_STATE) ? 1U : 0U;
    g_qtd_info[9] = (token & QTD_TOKEN_PID_MASK) >> QTD_TOKEN_PID_SHIFT;
    g_qtd_info[10] = (token & QTD_TOKEN_CERR_MASK) >> QTD_TOKEN_CERR_SHIFT;
    g_qtd_info[11] = (token & QTD_TOKEN_CPAGE_MASK) >> QTD_TOKEN_CPAGE_SHIFT;
    g_qtd_info[12] = (token & QTD_TOKEN_IOC) ? 1U : 0U;
    g_qtd_info[13] = (token & QTD_TOKEN_BYTES_MASK) >> QTD_TOKEN_BYTES_SHIFT;
    g_qtd_info[14] = (token & QTD_TOKEN_DATA_TOGGLE) ? 1U : 0U;
    g_qtd_info[15] = ehci_decode_qtd_token(token);
    return g_qtd_info[15];
}

WASM_EXPORT uint32_t ehci_get_qtd_info_field(uint32_t index) {
    if (index >= 16U) {
        return 0U;
    }
    return g_qtd_info[index];
}

WASM_EXPORT uint32_t ehci_build_qtd_token(
    uint8_t pid,
    uint8_t cerr,
    uint8_t c_page,
    uint8_t ioc,
    uint32_t total_bytes,
    uint8_t data_toggle,
    uint8_t active
) {
    uint32_t tok = 0U;
    if (total_bytes > 0x7FFFU) {
        total_bytes = 0x7FFFU;
    }
    tok |= ((uint32_t)(pid & 3U)) << QTD_TOKEN_PID_SHIFT;
    tok |= ((uint32_t)(cerr & 3U)) << QTD_TOKEN_CERR_SHIFT;
    tok |= ((uint32_t)(c_page & 7U)) << QTD_TOKEN_CPAGE_SHIFT;
    if (ioc != 0U) {
        tok |= QTD_TOKEN_IOC;
    }
    tok |= (total_bytes & 0x7FFFU) << QTD_TOKEN_BYTES_SHIFT;
    if (data_toggle != 0U) {
        tok |= QTD_TOKEN_DATA_TOGGLE;
    }
    if (active != 0U) {
        tok |= QTD_TOKEN_ACTIVE;
    }
    return tok;
}

/* ---- 2. Split-Transaction S-mask / C-mask generator (usb2lib.c:540-650) ---- */

/* Exact CMASKS wrap table from usb2lib.c:584-594 */
static const uint8_t g_ehci_cmasks[8] = {
    0x1CU, /* start HUFRAME 0 -> c-mask bits 2,3,4 */
    0x38U, /* start HUFRAME 1 -> c-mask bits 3,4,5 */
    0x70U, /* start HUFRAME 2 -> c-mask bits 4,5,6 */
    0xE0U, /* start HUFRAME 3 -> c-mask bits 5,6,7 */
    0xC1U, /* start HUFRAME 4 -> c-mask bits 6,7,0 */
    0x83U, /* start HUFRAME 5 -> c-mask bits 7,0,1 */
    0x07U, /* start HUFRAME 6 -> c-mask bits 0,1,2 */
    0x0EU  /* start HUFRAME 7 -> c-mask bits 1,2,3 */
};

/*
 * ConvertBtoHFrame() from usb2lib.c:540-547:
 * Host microframe leads budget microframe by 1; bframe 7 wraps to hframe 0
 * in the next 1 ms frame.
 */
static void ehci_b_to_h_uframe(uint8_t b_uframe, uint8_t *h_uframe, uint8_t *frame_wrap) {
    uint8_t bu = b_uframe & 7U;
    if (bu == 7U) {
        *h_uframe = 0U;
        *frame_wrap = 1U;
    } else {
        *h_uframe = (uint8_t)(bu + 1U);
        *frame_wrap = 0U;
    }
}

/*
 * Compute EHCI Split-Transaction S-mask (bits 0..7) and C-mask (bits 8..15)
 * packed into a uint32_t:
 *   bits  0..7 : InterruptScheduleMask (sMask)
 *   bits  8..15: SplitCompletionMask (cMask)
 *   bit  16    : H-frame wrapped into next 1 ms frame (b_uframe == 7)
 *   bits 17..20: number of start microframes consumed
 *
 * speed: 0 = FullSpeed (12 Mbps), 1 = LowSpeed (1.5 Mbps), 2 = HighSpeed (480 Mbps)
 * ep_type: 0 = Control, 1 = Iso, 2 = Bulk, 3 = Interrupt
 * direction: 0 = OUT, 1 = IN
 */
WASM_EXPORT uint32_t ehci_compute_split_masks(
    uint8_t speed,
    uint8_t ep_type,
    uint8_t direction,
    uint8_t start_uframe,
    uint32_t byte_count
) {
    uint8_t s_mask = 0U;
    uint8_t c_mask = 0U;
    uint8_t h_uframe = 0U;
    uint8_t frame_wrap = 0U;
    uint32_t num_starts = 1U;
    uint32_t i;

    if (speed == HC_EPCHAR_HIGH_SPEED) {
        /* High-speed endpoints do not use split transactions (usb2lib.c:558,605). */
        s_mask = (uint8_t)(1U << (start_uframe & 7U));
        return ((uint32_t)s_mask) | (1U << 17);
    }

    ehci_b_to_h_uframe(start_uframe, &h_uframe, &frame_wrap);

    if (ep_type == EHCI_EP_TYPE_INTERRUPT) {
        /*
         * Per USB 2.0 / usb2lib.c, LS/FS interrupt uses 1 start-split
         * microframe and the 3-bit wrapped C-mask table CMASKS[h_uframe].
         */
        s_mask = (uint8_t)(1U << h_uframe);
        c_mask = g_ehci_cmasks[h_uframe];
    } else if (ep_type == EHCI_EP_TYPE_CONTROL) {
        /*
         * LS/FS control endpoints behind a TT: OUT needs S-mask spanning
         * payload bytes; IN uses a single start-split plus 3 complete-splits.
         */
        if (direction == EHCI_DIR_OUT) {
            uint32_t per_uf = (speed == HC_EPCHAR_LOW_SPEED)
                ? EHCI_LS_BYTES_PER_UFRAME
                : EHCI_FS_BYTES_PER_UFRAME;
            num_starts = (byte_count + per_uf - 1U) / per_uf;
            if (num_starts == 0U) {
                num_starts = 1U;
            }
            if (num_starts > EHCI_UFRAMES_PER_FRAME) {
                num_starts = EHCI_UFRAMES_PER_FRAME;
            }
            for (i = 0; i < num_starts; i++) {
                s_mask |= (uint8_t)(1U << ((h_uframe + i) & 7U));
            }
            c_mask = g_ehci_cmasks[(h_uframe + (uint8_t)(num_starts - 1U)) & 7U];
        } else {
            s_mask = (uint8_t)(1U << h_uframe);
            c_mask = g_ehci_cmasks[h_uframe];
        }
    } else if (ep_type == EHCI_EP_TYPE_ISO) {
        /* Split ISO (usb2lib.c:616-650) */
        uint32_t per_uf = (speed == HC_EPCHAR_LOW_SPEED)
            ? EHCI_LS_BYTES_PER_UFRAME
            : EHCI_FS_BYTES_PER_UFRAME;
        uint32_t num_completes = (byte_count + per_uf - 1U) / per_uf;
        if (num_completes == 0U) {
            num_completes = 1U;
        }
        if (num_completes > EHCI_UFRAMES_PER_FRAME) {
            num_completes = EHCI_UFRAMES_PER_FRAME;
        }
        if (direction == EHCI_DIR_OUT) {
            num_starts = num_completes;
            for (i = 0; i < num_starts; i++) {
                s_mask |= (uint8_t)(1U << ((h_uframe + i) & 7U));
            }
            c_mask = 0U;
        } else {
            s_mask = (uint8_t)(1U << h_uframe);
            for (i = 0; i < num_completes; i++) {
                c_mask |= (uint8_t)(1U << ((h_uframe + 2U + i) & 7U));
            }
        }
    } else {
        /* Async bulk uses TT directly without periodic S/C-masks. */
        s_mask = 0U;
        c_mask = 0U;
        num_starts = 0U;
    }

    return ((uint32_t)s_mask) |
           (((uint32_t)c_mask) << 8) |
           (((uint32_t)frame_wrap) << 16) |
           ((num_starts & 0xFU) << 17);
}

WASM_EXPORT uint32_t ehci_get_cmask_table(uint8_t h_uframe) {
    return (uint32_t)g_ehci_cmasks[h_uframe & 7U];
}

/* ---- 3. qTD 5-page (<= 20 KiB) buffer pointer splitter (async.c:942) ---- */

/*
 * Static split descriptor for one qTD:
 *   page_ptr[0..4] : 5x 4 KiB-aligned page pointers (BufferPage[0] includes offset)
 *   page_offset    : start offset inside page 0 (0..4095)
 *   total_bytes    : bytes covered by this qTD (<= 20480)
 *   pages_used     : 1..5
 */
typedef struct _EHCI_QTD_SPLIT {
    uint32_t page_ptr[EHCI_MAX_QTD_PAGES];
    uint32_t page_offset;
    uint32_t total_bytes;
    uint32_t pages_used;
} EHCI_QTD_SPLIT;

static EHCI_QTD_SPLIT g_qtd_splits[MAX_SPLIT_QTDS];
static uint32_t g_qtd_split_count = 0U;

/*
 * Split a contiguous physical buffer [phys_addr, phys_addr + total_length)
 * across one or more qTDs, each covering at most 5x 4 KiB pages (<= 20 KiB).
 * Returns number of qTDs produced (clamped to MAX_SPLIT_QTDS), or 0 if
 * total_length == 0.
 *
 * Note: Per EHCI spec and async.c:970-1020, BufferPage[0] retains the
 * 12-bit CurrentOffset while BufferPage[1..4] are 4 KiB-aligned (low 12 bits 0).
 */
WASM_EXPORT uint32_t ehci_split_qtd_pages(uint32_t phys_addr, uint32_t total_length) {
    uint32_t remaining = total_length;
    uint32_t cur_addr = phys_addr;
    uint32_t count = 0U;
    uint32_t p;

    g_qtd_split_count = 0U;
    if (total_length == 0U) {
        return 0U;
    }

    while (remaining > 0U && count < MAX_SPLIT_QTDS) {
        EHCI_QTD_SPLIT *s = &g_qtd_splits[count];
        uint32_t offset = cur_addr & EHCI_OFFSET_MASK;
        uint32_t first_page_bytes = EHCI_PAGE_SIZE - offset;
        uint32_t max_this_qtd = first_page_bytes + ((EHCI_MAX_QTD_PAGES - 1U) * EHCI_PAGE_SIZE);
        uint32_t chunk = (remaining < max_this_qtd) ? remaining : max_this_qtd;
        uint32_t covered = 0U;
        uint32_t page_base = cur_addr & EHCI_PAGE_MASK;
        uint32_t pages_used = 0U;

        for (p = 0; p < EHCI_MAX_QTD_PAGES; p++) {
            s->page_ptr[p] = 0U;
        }

        /* BufferPage[0] carries the CurrentOffset in bits 0..11 */
        s->page_ptr[0] = cur_addr;
        s->page_offset = offset;
        covered = first_page_bytes;
        pages_used = 1U;

        for (p = 1; p < EHCI_MAX_QTD_PAGES && covered < chunk; p++) {
            page_base += EHCI_PAGE_SIZE;
            s->page_ptr[p] = page_base;
            covered += EHCI_PAGE_SIZE;
            pages_used++;
        }

        s->total_bytes = chunk;
        s->pages_used = pages_used;

        cur_addr += chunk;
        remaining -= chunk;
        count++;
    }

    g_qtd_split_count = count;
    return count;
}

WASM_EXPORT uint32_t ehci_get_qtd_split_count(void) {
    return g_qtd_split_count;
}

WASM_EXPORT uint32_t ehci_get_qtd_split_page(uint32_t qtd_idx, uint32_t page_idx) {
    if (qtd_idx >= g_qtd_split_count || page_idx >= EHCI_MAX_QTD_PAGES) {
        return 0U;
    }
    return g_qtd_splits[qtd_idx].page_ptr[page_idx];
}

WASM_EXPORT uint32_t ehci_get_qtd_split_bytes(uint32_t qtd_idx) {
    if (qtd_idx >= g_qtd_split_count) {
        return 0U;
    }
    return g_qtd_splits[qtd_idx].total_bytes;
}

WASM_EXPORT uint32_t ehci_get_qtd_split_offset(uint32_t qtd_idx) {
    if (qtd_idx >= g_qtd_split_count) {
        return 0U;
    }
    return g_qtd_splits[qtd_idx].page_offset;
}

WASM_EXPORT uint32_t ehci_get_qtd_split_pages_used(uint32_t qtd_idx) {
    if (qtd_idx >= g_qtd_split_count) {
        return 0U;
    }
    return g_qtd_splits[qtd_idx].pages_used;
}

/* ---- 4. Async schedule QH ring insert/unlink (async.c:799-922) ---- */

/*
 * Simplified static model of HCD_QUEUEHEAD_DESCRIPTOR entries.
 * Index 0 is the static async ring head (AsyncQueueHead) with
 * EHCI_QH_FLAG_STATIC and HeadOfReclimationList (H-bit) = 1.
 */
typedef struct _EHCI_QH_NODE {
    uint32_t hlink;         /* HW_LINK_POINTER (phys | EHCI_DTYPE_QH) */
    uint32_t ep_chars;      /* HC_ENDPOINT_CHARACTERSITICS */
    uint32_t ep_caps;       /* HC_ENDPOINT_CAPABILITIES */
    uint32_t phys_addr;
    uint32_t qh_flags;
    uint32_t next_idx;
    uint32_t prev_idx;
} EHCI_QH_NODE;

static EHCI_QH_NODE g_qh_ring[MAX_ASYNC_QHS];
static uint32_t g_async_list_addr = 0U;
static uint32_t g_async_cache_flushes = 0U;

static uint32_t ehci_make_qh_link(uint32_t phys_addr) {
    uint32_t link = phys_addr & EHCI_LINK_ADDR_MASK;
    link |= EHCI_DTYPE_QH;
    return link;
}

WASM_EXPORT uint32_t ehci_async_ring_init(void) {
    uint32_t i;
    for (i = 0; i < MAX_ASYNC_QHS; i++) {
        g_qh_ring[i].hlink = EHCI_TERMINATE_BIT;
        g_qh_ring[i].ep_chars = 0U;
        g_qh_ring[i].ep_caps = 0U;
        g_qh_ring[i].phys_addr = QH_POOL_BASE_PHYS + (i * QH_PHYS_STRIDE);
        g_qh_ring[i].qh_flags = 0U;
        g_qh_ring[i].next_idx = i;
        g_qh_ring[i].prev_idx = i;
    }
    /* Slot 0 is the static head QH with H-bit = 1 (usbehci.c:172) */
    g_qh_ring[0].ep_chars = HC_EPCHAR_HEAD_OF_RECLAMATION;
    g_qh_ring[0].qh_flags = EHCI_QH_FLAG_STATIC | EHCI_QH_FLAG_IN_SCHEDULE;
    g_qh_ring[0].hlink = ehci_make_qh_link(g_qh_ring[0].phys_addr);
    g_qh_ring[0].next_idx = 0U;
    g_qh_ring[0].prev_idx = 0U;
    g_async_list_addr = g_qh_ring[0].phys_addr;
    g_async_cache_flushes = 0U;
    return g_qh_ring[0].phys_addr;
}

/*
 * Matches EHCI_InsertQueueHeadInAsyncList() in async.c:799-852.
 * Inserts slot qh_idx immediately after the static AsyncQueueHead (slot 0),
 * preserving H-bit = 1 solely on the static head QH.
 * Returns 1 on success, 0 on invalid slot or already in schedule.
 */
WASM_EXPORT uint32_t ehci_async_qh_insert(uint32_t qh_idx, uint32_t ep_chars, uint32_t ep_caps) {
    uint32_t next_idx;
    if (qh_idx == 0U || qh_idx >= MAX_ASYNC_QHS) {
        return 0U;
    }
    if ((g_qh_ring[qh_idx].qh_flags & EHCI_QH_FLAG_IN_SCHEDULE) != 0U) {
        return 0U;
    }

    next_idx = g_qh_ring[0].next_idx;

    /* Clear H-bit on inserted transfer QHs so only static head owns H=1 */
    g_qh_ring[qh_idx].ep_chars = ep_chars & ~HC_EPCHAR_HEAD_OF_RECLAMATION;
    g_qh_ring[qh_idx].ep_caps = ep_caps;

    g_qh_ring[qh_idx].hlink = g_qh_ring[0].hlink;
    g_qh_ring[qh_idx].next_idx = next_idx;
    g_qh_ring[qh_idx].prev_idx = 0U;

    g_qh_ring[next_idx].prev_idx = qh_idx;

    g_qh_ring[0].hlink = ehci_make_qh_link(g_qh_ring[qh_idx].phys_addr);
    g_qh_ring[0].next_idx = qh_idx;

    g_qh_ring[qh_idx].qh_flags |= EHCI_QH_FLAG_IN_SCHEDULE;
    g_qh_ring[qh_idx].qh_flags &= ~EHCI_QH_FLAG_QH_REMOVED;
    return 1U;
}

/*
 * Matches EHCI_RemoveQueueHeadFromAsyncList() in async.c:855-922.
 * Unlinks qh_idx, updates AsyncListAddr to static head if it pointed to
 * the removed QH, increments cache flush counter, and clears IN_SCHEDULE.
 */
WASM_EXPORT uint32_t ehci_async_qh_remove(uint32_t qh_idx) {
    uint32_t next_idx;
    uint32_t prev_idx;
    if (qh_idx == 0U || qh_idx >= MAX_ASYNC_QHS) {
        return 0U;
    }
    if ((g_qh_ring[qh_idx].qh_flags & EHCI_QH_FLAG_IN_SCHEDULE) == 0U) {
        return 0U;
    }

    next_idx = g_qh_ring[qh_idx].next_idx;
    prev_idx = g_qh_ring[qh_idx].prev_idx;

    g_qh_ring[prev_idx].hlink = ehci_make_qh_link(g_qh_ring[next_idx].phys_addr);
    g_qh_ring[prev_idx].next_idx = next_idx;
    g_qh_ring[next_idx].prev_idx = prev_idx;

    g_async_cache_flushes++;

    if (g_async_list_addr == g_qh_ring[qh_idx].phys_addr) {
        g_async_list_addr = ehci_make_qh_link(g_qh_ring[0].phys_addr);
    }

    g_qh_ring[qh_idx].qh_flags &= ~EHCI_QH_FLAG_IN_SCHEDULE;
    g_qh_ring[qh_idx].qh_flags |= EHCI_QH_FLAG_QH_REMOVED;
    g_qh_ring[qh_idx].next_idx = qh_idx;
    g_qh_ring[qh_idx].prev_idx = qh_idx;
    return 1U;
}

WASM_EXPORT uint32_t ehci_async_qh_get_hlink(uint32_t qh_idx) {
    if (qh_idx >= MAX_ASYNC_QHS) {
        return EHCI_TERMINATE_BIT;
    }
    return g_qh_ring[qh_idx].hlink;
}

WASM_EXPORT uint32_t ehci_async_qh_get_flags(uint32_t qh_idx) {
    if (qh_idx >= MAX_ASYNC_QHS) {
        return 0U;
    }
    return g_qh_ring[qh_idx].qh_flags;
}

WASM_EXPORT uint32_t ehci_async_qh_get_epchars(uint32_t qh_idx) {
    if (qh_idx >= MAX_ASYNC_QHS) {
        return 0U;
    }
    return g_qh_ring[qh_idx].ep_chars;
}

WASM_EXPORT uint32_t ehci_async_qh_get_next(uint32_t qh_idx) {
    if (qh_idx >= MAX_ASYNC_QHS) {
        return 0U;
    }
    return g_qh_ring[qh_idx].next_idx;
}

WASM_EXPORT uint32_t ehci_async_qh_get_prev(uint32_t qh_idx) {
    if (qh_idx >= MAX_ASYNC_QHS) {
        return 0U;
    }
    return g_qh_ring[qh_idx].prev_idx;
}

WASM_EXPORT uint32_t ehci_async_get_list_addr(void) {
    return g_async_list_addr;
}

WASM_EXPORT uint32_t ehci_async_get_cache_flushes(void) {
    return g_async_cache_flushes;
}

WASM_EXPORT void ehci_async_set_list_addr_for_test(uint32_t qh_idx) {
    if (qh_idx < MAX_ASYNC_QHS) {
        g_async_list_addr = g_qh_ring[qh_idx].phys_addr;
    }
}

/* ---- 5. Root hub PORTSC -> RH_PORT_STATUS translator (roothub.c:280-377) ---- */

static uint32_t g_rh_connect_change_mask = 0U;
static uint32_t g_rh_reset_change_mask = 0U;
static uint32_t g_rh_suspend_change_mask = 0U;

WASM_EXPORT void ehci_rh_reset_state(void) {
    g_rh_connect_change_mask = 0U;
    g_rh_reset_change_mask = 0U;
    g_rh_suspend_change_mask = 0U;
}

WASM_EXPORT void ehci_rh_set_emulated_changes(
    uint8_t port_num,
    uint8_t connect_chg,
    uint8_t reset_chg,
    uint8_t suspend_chg
) {
    uint32_t bit;
    if (port_num == 0U || port_num > MAX_RH_PORTS) {
        return;
    }
    bit = 1U << (uint32_t)(port_num - 1U);
    if (connect_chg != 0U) {
        g_rh_connect_change_mask |= bit;
    } else {
        g_rh_connect_change_mask &= ~bit;
    }
    if (reset_chg != 0U) {
        g_rh_reset_change_mask |= bit;
    } else {
        g_rh_reset_change_mask &= ~bit;
    }
    if (suspend_chg != 0U) {
        g_rh_suspend_change_mask |= bit;
    } else {
        g_rh_suspend_change_mask &= ~bit;
    }
}

/*
 * Matches EHCI_RH_GetPortStatus() in roothub.c:280-377.
 * Translates raw EHCI PORTSC to NT 5.1 RH_PORT_STATUS (32-bit).
 * If LineStatus == 1 (K-state, low-speed) while connected, disabled, not
 * suspended, and not already owned by CC (and !cc_disabled), returns
 * RH_PORT_OWNED_BY_CC only to signal immediate handoff to companion controller.
 */
WASM_EXPORT uint32_t ehci_rh_translate_portsc(
    uint8_t port_num,
    uint32_t portsc,
    uint8_t cc_disabled
) {
    uint32_t status = 0U;
    uint32_t bit = 0U;
    uint32_t line_status = (portsc & PORTSC_LINE_STATUS_MASK) >> PORTSC_LINE_STATUS_SHIFT;
    uint32_t connected = (portsc & PORTSC_CONNECT) ? 1U : 0U;
    uint32_t enabled = (portsc & PORTSC_ENABLE) ? 1U : 0U;
    uint32_t suspended = (portsc & PORTSC_SUSPEND) ? 1U : 0U;
    uint32_t owned_by_cc = (portsc & PORTSC_OWNED_BY_CC) ? 1U : 0U;

    if (port_num > 0U && port_num <= MAX_RH_PORTS) {
        bit = 1U << (uint32_t)(port_num - 1U);
    }

    /* Low-speed detect -> immediate CC handoff (roothub.c:302-317) */
    if (line_status == 1U &&
        owned_by_cc == 0U &&
        suspended == 0U &&
        enabled == 0U &&
        connected == 1U &&
        cc_disabled == 0U) {
        return RH_PORT_OWNED_BY_CC;
    }

    if (connected != 0U) {
        status |= RH_PORT_CONNECTED;
    }
    if (enabled != 0U) {
        status |= RH_PORT_ENABLED;
    }
    if (suspended != 0U) {
        status |= RH_PORT_SUSPENDED;
    }
    if ((portsc & PORTSC_OVERCURRENT_ACTIVE) != 0U) {
        status |= RH_PORT_OVERCURRENT;
    }
    if ((portsc & PORTSC_RESET) != 0U) {
        status |= RH_PORT_RESET;
    }
    if ((portsc & PORTSC_PORT_POWER) != 0U) {
        status |= RH_PORT_POWER_ON;
    }
    if (owned_by_cc != 0U) {
        status |= RH_PORT_OWNED_BY_CC;
    }

    /*
     * Per roothub.c:339-348, EHCI always reports HighSpeed=1, LowSpeed=0
     * (including when disconnected, working around usbhub refresh bug).
     */
    status |= RH_PORT_HIGH_SPEED;

    /* Latch hardware PortConnectChange into emulated mask (roothub.c:352-354) */
    if ((portsc & PORTSC_CONNECT_CHANGE) != 0U && bit != 0U) {
        g_rh_connect_change_mask |= bit;
    }

    if ((portsc & PORTSC_ENABLE_CHANGE) != 0U) {
        status |= RH_PORT_ENABLE_CHANGE;
    }
    if ((portsc & PORTSC_OVERCURRENT_CHANGE) != 0U) {
        status |= RH_PORT_OVERCURRENT_CHANGE;
    }

    if ((g_rh_reset_change_mask & bit) != 0U) {
        status |= RH_PORT_RESET_CHANGE;
    }
    if ((g_rh_connect_change_mask & bit) != 0U) {
        status |= RH_PORT_CONNECT_CHANGE;
    }
    if ((g_rh_suspend_change_mask & bit) != 0U) {
        status |= RH_PORT_SUSPEND_CHANGE;
    }

    return status;
}

/* ---- 6. FRINDEX rollover & USBSTS IRQ filter (int.c:69-111) ---- */

static uint32_t g_last_frame = 0U;
static uint32_t g_frame_high_part = 0U;

WASM_EXPORT void ehci_frame_counter_reset(void) {
    g_last_frame = 0U;
    g_frame_high_part = 0U;
}

/*
 * Matches EHCI_InterruptService() in int.c:94-110.
 * Tracks the 32-bit 1 ms frame counter across 11-bit FRINDEX rollovers.
 */
WASM_EXPORT uint32_t ehci_update_frame_counter(uint32_t frindex) {
    uint32_t frame_number = (frindex & 0x3FFFU) >> 3;
    if (((g_last_frame ^ frame_number) & 0x0400U) != 0U) {
        g_frame_high_part += 0x0800U - ((frame_number ^ g_frame_high_part) & 0x0400U);
    }
    g_last_frame = frame_number;
    return g_frame_high_part | frame_number;
}

/* Matches HcInterruptStatusMask filtering in int.c:71-73 */
WASM_EXPORT uint32_t ehci_filter_irq_status(uint32_t usbsts, uint32_t usbintr) {
    return (usbsts & HC_INTERRUPT_STATUS_MASK) & (usbintr & HC_INTERRUPT_STATUS_MASK);
}

WASM_EXPORT void ehci_reset_all_state(void) {
    ehci_zero_u32(g_qtd_info, 16U);
    ehci_zero_u8((uint8_t *)g_qtd_splits, (uint32_t)sizeof(g_qtd_splits));
    g_qtd_split_count = 0U;
    ehci_async_ring_init();
    ehci_rh_reset_state();
    ehci_frame_counter_reset();
}
