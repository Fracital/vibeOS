/*
 * NT 5.1 (Windows XP SP1) USB 1.1 UHCI Miniport Driver (usbuhci.sys /
 * drivers/wdm/usb/hcd/miniport/usbuhci) core TD/QH schedule,
 * status->USBD_STATUS, frame list interval walker, and root hub PORTSC
 * translator ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/usb/hcd/miniport/usbuhci/uhci.h:
 *       PORTSC (bits 0..12), TD_LINK_POINTER (T, Q, Vf, LinkPointer),
 *       QH_LINK_POINTER (T, Q, LinkPointer), HW_QUEUE_HEAD (8 bytes),
 *       InPID (0x69), OutPID (0xE1), SetupPID (0x2D), GetPID(ad),
 *       NULL_PACKET_LENGTH (0x7FF), MAXIMUM_LENGTH(l), ACTUAL_LENGTH(l),
 *       HC_QTD_TOKEN, HC_QTD_CONTROL, CONTROL_STATUS_MASK (0x007E0000),
 *       HW_QUEUE_ELEMENT_TD (16 bytes).
 *   - drivers/wdm/usb/hcd/miniport/usbuhci/usbuhci.h:
 *       MASK_CHANGE_BITS(p), MAX_INTERVAL (32), MAX_INTERVAL_MASK(i),
 *       UHCI_MAX_FRAME (1024), ACTUAL_FRAME(f),
 *       QH_INTERRUPT_1ms..32ms, QH_INTERRUPT_INDEX(x),
 *       NO_INTERRUPT_QH_LISTS (63), UHCI_QH_FLAG_IN_SCHEDULE (0x01),
 *       UHCI_QH_FLAG_QH_REMOVED (0x02), UHCI_NUMBER_PORTS (2),
 *       SIG_HCD_IQH/CQH/BQH/QH.
 *   - drivers/wdm/usb/hcd/miniport/usbuhci/usbuhci.c:
 *       UhciGetErrorFromTD() (lines 2185-2240),
 *       NextQH[63] interrupt schedule tree (lines 411-416),
 *       frame list initialization loop (lines 521-522).
 *   - drivers/wdm/usb/hcd/miniport/usbuhci/async.c:
 *       UhciInsertQh() (lines 76-134), UhciUnlinkQh() (lines 136-185),
 *       byteCount completion rule (line 835).
 *   - drivers/wdm/usb/hcd/miniport/usbuhci/roothub.c:
 *       UhciRHGetRootHubData() (lines 62-97),
 *       UhciRHGetStatus() (lines 105-116),
 *       UhciRHPortEnable() (lines 138-160),
 *       UhciRHGetPortStatus() (lines 218-282).
 *   - drivers/wdm/usb/hcd/inc/usbhcdi.h:
 *       RH_PORT_STATUS bit layout (lines 1619-1652).
 *   - public/sdk/inc/usb.h:
 *       USBD_STATUS_* hex constants (lines 308-378).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- UHCI constants (uhci.h) ---- */

#define UHCI_IN_PID                     0x69U
#define UHCI_OUT_PID                    0xE1U
#define UHCI_SETUP_PID                  0x2DU

#define UHCI_LINK_TERMINATE             (1U << 0)
#define UHCI_LINK_QH                    (1U << 1)
#define UHCI_LINK_DEPTH_FIRST           (1U << 2)
#define UHCI_LINK_FLAGS_MASK            0x00000007U
#define UHCI_LINK_ADDR_MASK             0xFFFFFFF0U

#define UHCI_NULL_PACKET_LENGTH         0x7FFU
#define UHCI_MAXIMUM_LENGTH(l)          ((l) == 0U ? UHCI_NULL_PACKET_LENGTH : ((l) - 1U))
#define UHCI_ACTUAL_LENGTH(l)           ((l) == UHCI_NULL_PACKET_LENGTH ? 0U : ((l) + 1U))

#define UHCI_CONTROL_STATUS_MASK        0x007E0000U
#define UHCI_TD_STS_BITSTUFF            (1U << 17)
#define UHCI_TD_STS_TIMEOUT_CRC         (1U << 18)
#define UHCI_TD_STS_NAK                 (1U << 19)
#define UHCI_TD_STS_BABBLE              (1U << 20)
#define UHCI_TD_STS_DATA_BUF_ERR        (1U << 21)
#define UHCI_TD_STS_STALLED             (1U << 22)
#define UHCI_TD_STS_ACTIVE              (1U << 23)
#define UHCI_TD_CTRL_IOC                (1U << 24)
#define UHCI_TD_CTRL_ISO                (1U << 25)
#define UHCI_TD_CTRL_LS                 (1U << 26)
#define UHCI_TD_CTRL_ERRCOUNT_SHIFT     27U
#define UHCI_TD_CTRL_ERRCOUNT_MASK      (3U << 27)
#define UHCI_TD_CTRL_SPD                (1U << 29)

/* PORTSC register bits (uhci.h) */
#define UHCI_PORTSC_CCS                 (1U << 0)   /* PortConnect */
#define UHCI_PORTSC_CSC                 (1U << 1)   /* PortConnectChange */
#define UHCI_PORTSC_PED                 (1U << 2)   /* PortEnable */
#define UHCI_PORTSC_PEDC                (1U << 3)   /* PortEnableChange */
#define UHCI_PORTSC_LS_SHIFT            4U          /* LineStatus bits 4..5 */
#define UHCI_PORTSC_LS_MASK             (3U << 4)
#define UHCI_PORTSC_RD                  (1U << 6)   /* ResumeDetect */
#define UHCI_PORTSC_LOW_SPEED           (1U << 8)   /* LowSpeedDevice */
#define UHCI_PORTSC_RESET               (1U << 9)   /* PortReset */
#define UHCI_PORTSC_OVERCURRENT         (1U << 10)  /* Overcurrent (PIIX4) */
#define UHCI_PORTSC_OVERCURRENT_CHG     (1U << 11)  /* OvercurrentChange (PIIX4) */
#define UHCI_PORTSC_SUSPEND             (1U << 12)  /* Suspend */

/* ---- USBHCDI RH_PORT_STATUS bits (usbhcdi.h lines 1619-1652) ---- */

#define RH_PS_CONNECTED                 (1U << 0)
#define RH_PS_ENABLED                   (1U << 1)
#define RH_PS_SUSPENDED                 (1U << 2)
#define RH_PS_OVERCURRENT               (1U << 3)
#define RH_PS_RESET                     (1U << 4)
#define RH_PS_POWER_ON                  (1U << 8)
#define RH_PS_LOW_SPEED                 (1U << 9)
#define RH_PS_HIGH_SPEED                (1U << 10)
#define RH_PS_CONNECT_CHANGE            (1U << 16)
#define RH_PS_ENABLE_CHANGE             (1U << 17)
#define RH_PS_SUSPEND_CHANGE            (1U << 18)
#define RH_PS_OVERCURRENT_CHANGE        (1U << 19)
#define RH_PS_RESET_CHANGE              (1U << 20)

#define USB_GETSTATUS_SELF_POWERED      0x0001U

/* ---- USBD_STATUS codes (public/sdk/inc/usb.h) ---- */

#define USBD_STATUS_SUCCESS             0x00000000U
#define USBD_STATUS_CRC                 0xC0000001U
#define USBD_STATUS_STALL_PID           0xC0000004U
#define USBD_STATUS_DEV_NOT_RESPONDING  0xC0000005U
#define USBD_STATUS_DATA_OVERRUN        0xC0000008U
#define USBD_STATUS_BUFFER_OVERRUN      0xC000000CU
#define USBD_STATUS_INTERNAL_HC_ERROR   0x80000800U
#define USBD_STATUS_ERROR_SHORT_TRANSFER 0x80000900U

/* ---- Frame list / QH schedule constants (usbuhci.h) ---- */

#define UHCI_MAX_INTERVAL               32U
#define UHCI_MAX_FRAME                  1024U
#define UHCI_ACTUAL_FRAME(f)            ((f) & 0x000003FFU)
#define UHCI_QH_INTERRUPT_32MS          31U
#define UHCI_NO_INTERRUPT_QH_LISTS      63U
#define UHCI_NUMBER_PORTS               2U

#define UHCI_QH_FLAG_IN_SCHEDULE        0x00000001U
#define UHCI_QH_FLAG_QH_REMOVED         0x00000002U

#define UHCI_SCHED_MAX_QH               64U
#define UHCI_SCHED_NONE                 0xFFFFFFFFU

/* ---- Static state (no heap, 64 KiB wasm32 stack limit) ---- */

typedef struct {
    uint32_t hlink;
    uint32_t vlink;
    uint32_t phys_addr;
    uint32_t sig;
    uint32_t flags;
    uint32_t next_slot;
    uint32_t prev_slot;
    uint32_t used;
} UhciQhNode;

static UhciQhNode g_qh_pool[UHCI_SCHED_MAX_QH];
static uint32_t g_last_bulk_slot = UHCI_SCHED_NONE;
static uint32_t g_control_qh_phys = 0U;
static uint32_t g_bulk_qh_phys = 0U;
static uint32_t g_frame_list[UHCI_MAX_FRAME];
static uint8_t g_scratch[4096];

/*
 * Exact interrupt QH binary tree parent table from NT 5.1 usbuhci.c
 * lines 411-416 (entries 0..62 representing 1ms..32ms lists).
 */
static const uint8_t g_next_qh[UHCI_NO_INTERRUPT_QH_LISTS] = {
    0,
    0, 0,
    1, 2, 1, 2,
    3, 4, 5, 6, 3, 4, 5, 6,
    7, 8, 9, 10, 11, 12, 13, 14, 7, 8, 9, 10, 11, 12, 13, 14,
    15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
    15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30
};

/* ---- Little-endian byte helpers (avoid unaligned traps/libc) ---- */

static void write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFU);
    dst[1] = (uint8_t)((val >> 8) & 0xFFU);
    dst[2] = (uint8_t)((val >> 16) & 0xFFU);
    dst[3] = (uint8_t)((val >> 24) & 0xFFU);
}

static uint32_t read_u32_le(const uint8_t *src) {
    return ((uint32_t)src[0]) |
           (((uint32_t)src[1]) << 8) |
           (((uint32_t)src[2]) << 16) |
           (((uint32_t)src[3]) << 24);
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

/* ---- Scratch buffer export ---- */

WASM_EXPORT
uint32_t uhci_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

/* ---- 16-byte UHCI Transfer Descriptor (TD) encode/decode ---- */

WASM_EXPORT
uint32_t uhci_td_link_encode(uint32_t addr, uint32_t vf, uint32_t q, uint32_t t) {
    uint32_t val = addr & UHCI_LINK_ADDR_MASK;
    if (t != 0U) {
        val |= UHCI_LINK_TERMINATE;
    }
    if (q != 0U) {
        val |= UHCI_LINK_QH;
    }
    if (vf != 0U) {
        val |= UHCI_LINK_DEPTH_FIRST;
    }
    return val;
}

WASM_EXPORT
uint32_t uhci_td_link_addr(uint32_t link) {
    return link & UHCI_LINK_ADDR_MASK;
}

WASM_EXPORT
uint32_t uhci_td_link_flags(uint32_t link) {
    return link & UHCI_LINK_FLAGS_MASK;
}

WASM_EXPORT
uint32_t uhci_td_ctrl_encode(
    uint32_t act_len,
    uint32_t status_bits,
    uint32_t ioc,
    uint32_t iso,
    uint32_t ls,
    uint32_t err_count,
    uint32_t spd
) {
    uint32_t raw_len = UHCI_MAXIMUM_LENGTH(act_len) & 0x7FFU;
    uint32_t val = raw_len | (status_bits & (UHCI_CONTROL_STATUS_MASK | UHCI_TD_STS_ACTIVE));
    if (ioc != 0U) {
        val |= UHCI_TD_CTRL_IOC;
    }
    if (iso != 0U) {
        val |= UHCI_TD_CTRL_ISO;
    }
    if (ls != 0U) {
        val |= UHCI_TD_CTRL_LS;
    }
    val |= (err_count & 0x3U) << UHCI_TD_CTRL_ERRCOUNT_SHIFT;
    if (spd != 0U) {
        val |= UHCI_TD_CTRL_SPD;
    }
    return val;
}

WASM_EXPORT
uint32_t uhci_td_ctrl_actlen(uint32_t ctrl) {
    uint32_t raw = ctrl & 0x7FFU;
    return UHCI_ACTUAL_LENGTH(raw);
}

WASM_EXPORT
uint32_t uhci_td_ctrl_status(uint32_t ctrl) {
    return ctrl & UHCI_CONTROL_STATUS_MASK;
}

WASM_EXPORT
uint32_t uhci_td_ctrl_errcount(uint32_t ctrl) {
    return (ctrl & UHCI_TD_CTRL_ERRCOUNT_MASK) >> UHCI_TD_CTRL_ERRCOUNT_SHIFT;
}

WASM_EXPORT
uint32_t uhci_td_ctrl_flags(uint32_t ctrl) {
    /* Active (23), IOC (24), Iso (25), LS (26), SPD (29) */
    return ctrl & (UHCI_TD_STS_ACTIVE | UHCI_TD_CTRL_IOC |
                   UHCI_TD_CTRL_ISO | UHCI_TD_CTRL_LS | UHCI_TD_CTRL_SPD);
}

WASM_EXPORT
uint32_t uhci_td_token_encode(
    uint8_t pid,
    uint8_t dev_addr,
    uint8_t endpt,
    uint32_t toggle,
    uint32_t max_len
) {
    uint32_t raw_max = UHCI_MAXIMUM_LENGTH(max_len) & 0x7FFU;
    uint32_t tok = ((uint32_t)pid) |
                   (((uint32_t)(dev_addr & 0x7FU)) << 8) |
                   (((uint32_t)(endpt & 0x0FU)) << 15) |
                   ((toggle & 0x1U) << 19) |
                   (raw_max << 21);
    return tok;
}

WASM_EXPORT
uint32_t uhci_td_token_pid(uint32_t token) {
    return token & 0xFFU;
}

WASM_EXPORT
uint32_t uhci_td_token_devaddr(uint32_t token) {
    return (token >> 8) & 0x7FU;
}

WASM_EXPORT
uint32_t uhci_td_token_endpt(uint32_t token) {
    return (token >> 15) & 0x0FU;
}

WASM_EXPORT
uint32_t uhci_td_token_toggle(uint32_t token) {
    return (token >> 19) & 0x1U;
}

WASM_EXPORT
uint32_t uhci_td_token_maxlen(uint32_t token) {
    uint32_t raw = (token >> 21) & 0x7FFU;
    return UHCI_ACTUAL_LENGTH(raw);
}

WASM_EXPORT
void uhci_td_encode(
    uint32_t out_ptr,
    uint32_t link,
    uint32_t ctrl,
    uint32_t token,
    uint32_t buf_ptr
) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    write_u32_le(p + 0, link);
    write_u32_le(p + 4, ctrl);
    write_u32_le(p + 8, token);
    write_u32_le(p + 12, buf_ptr);
}

WASM_EXPORT
uint32_t uhci_td_get_word(uint32_t td_ptr, uint32_t word_idx) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)td_ptr;
    if (word_idx >= 4U) {
        return 0U;
    }
    return read_u32_le(p + (word_idx << 2));
}

WASM_EXPORT
uint32_t uhci_get_pid_for_ep(uint8_t ep_addr) {
    /* GetPID(ad) macro from uhci.h */
    return ((ep_addr & 0x80U) == 0x80U) ? UHCI_IN_PID : UHCI_OUT_PID;
}

/* ---- TD Control/Status -> USBD_STATUS mapping (usbuhci.c:2185-2240) ---- */

WASM_EXPORT
uint32_t uhci_td_to_usbd_status(uint32_t ctrl, uint32_t token) {
    uint32_t act_len = UHCI_ACTUAL_LENGTH(ctrl & 0x7FFU);
    uint32_t max_len = UHCI_ACTUAL_LENGTH((token >> 21) & 0x7FFU);

    if ((ctrl & UHCI_CONTROL_STATUS_MASK) != 0U) {
        uint32_t stalled = (ctrl & UHCI_TD_STS_STALLED) != 0U;
        uint32_t babble = (ctrl & UHCI_TD_STS_BABBLE) != 0U;
        uint32_t timeout_crc = (ctrl & UHCI_TD_STS_TIMEOUT_CRC) != 0U;
        uint32_t db_err = (ctrl & UHCI_TD_STS_DATA_BUF_ERR) != 0U;

        if (stalled && babble) {
            return USBD_STATUS_BUFFER_OVERRUN;
        } else if (timeout_crc && stalled) {
            return USBD_STATUS_DEV_NOT_RESPONDING;
        } else if (timeout_crc && act_len != 0U) {
            return USBD_STATUS_CRC;
        } else if (timeout_crc && act_len == 0U) {
            return USBD_STATUS_DEV_NOT_RESPONDING;
        } else if (db_err) {
            return USBD_STATUS_DATA_OVERRUN;
        } else if (stalled) {
            return USBD_STATUS_STALL_PID;
        } else {
            return USBD_STATUS_INTERNAL_HC_ERROR;
        }
    } else {
        uint32_t iso = (ctrl & UHCI_TD_CTRL_ISO) != 0U;
        if ((act_len < max_len) && !iso) {
            return USBD_STATUS_ERROR_SHORT_TRANSFER;
        }
    }

    return USBD_STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t uhci_td_bytes_transferred(uint32_t ctrl, uint32_t token) {
    /*
     * Matches async.c line 835 combined with usbuhci.c:2127-2133 where
     * short transfer is promoted to success for byte accounting.
     */
    uint32_t st = uhci_td_to_usbd_status(ctrl, token);
    if (st == USBD_STATUS_SUCCESS || st == USBD_STATUS_ERROR_SHORT_TRANSFER) {
        return UHCI_ACTUAL_LENGTH(ctrl & 0x7FFU);
    }
    return 0U;
}

WASM_EXPORT
uint32_t uhci_usbd_status_is_error(uint32_t usbd_status) {
    /* High 2 bits == 0xC0 means error (usb.h USBD_ERROR macro) */
    return ((usbd_status & 0xC0000000U) == 0xC0000000U) ? 1U : 0U;
}

/* ---- 8-byte UHCI Queue Head (QH) encode/decode ---- */

WASM_EXPORT
uint32_t uhci_qh_link_encode(uint32_t addr, uint32_t q, uint32_t t) {
    uint32_t val = addr & UHCI_LINK_ADDR_MASK;
    if (t != 0U) {
        val |= UHCI_LINK_TERMINATE;
    }
    if (q != 0U) {
        val |= UHCI_LINK_QH;
    }
    return val;
}

WASM_EXPORT
uint32_t uhci_qh_link_addr(uint32_t link) {
    return link & UHCI_LINK_ADDR_MASK;
}

WASM_EXPORT
uint32_t uhci_qh_link_flags(uint32_t link) {
    /* QH_LINK_POINTER uses bits 0 (T) and 1 (Q); bits 2..3 are reserved */
    return link & 0x3U;
}

WASM_EXPORT
void uhci_qh_encode(uint32_t out_ptr, uint32_t hlink, uint32_t vlink) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    write_u32_le(p + 0, hlink);
    write_u32_le(p + 4, vlink);
}

WASM_EXPORT
uint32_t uhci_qh_get_hlink(uint32_t qh_ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)qh_ptr;
    return read_u32_le(p + 0);
}

WASM_EXPORT
uint32_t uhci_qh_get_vlink(uint32_t qh_ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)qh_ptr;
    return read_u32_le(p + 4);
}

/* ---- Async schedule QH pool link/unlink helpers (async.c:76-185) ---- */

WASM_EXPORT
void uhci_sched_reset(void) {
    uint32_t i;
    zero_bytes((uint8_t *)&g_qh_pool[0], (uint32_t)sizeof(g_qh_pool));
    for (i = 0U; i < UHCI_SCHED_MAX_QH; i++) {
        g_qh_pool[i].hlink = UHCI_LINK_TERMINATE;
        g_qh_pool[i].vlink = UHCI_LINK_TERMINATE;
        g_qh_pool[i].next_slot = UHCI_SCHED_NONE;
        g_qh_pool[i].prev_slot = UHCI_SCHED_NONE;
    }
    g_last_bulk_slot = UHCI_SCHED_NONE;
    g_control_qh_phys = 0U;
    g_bulk_qh_phys = 0U;
}

WASM_EXPORT
void uhci_sched_set_static_addrs(uint32_t control_phys, uint32_t bulk_phys) {
    g_control_qh_phys = control_phys & UHCI_LINK_ADDR_MASK;
    g_bulk_qh_phys = bulk_phys & UHCI_LINK_ADDR_MASK;
}

WASM_EXPORT
uint32_t uhci_sched_alloc_qh(uint32_t phys_addr, uint32_t sig) {
    uint32_t i;
    for (i = 0U; i < UHCI_SCHED_MAX_QH; i++) {
        if (g_qh_pool[i].used == 0U) {
            g_qh_pool[i].used = 1U;
            g_qh_pool[i].phys_addr = phys_addr & UHCI_LINK_ADDR_MASK;
            g_qh_pool[i].sig = sig;
            g_qh_pool[i].flags = 0U;
            g_qh_pool[i].hlink = UHCI_LINK_TERMINATE;
            g_qh_pool[i].vlink = UHCI_LINK_TERMINATE;
            g_qh_pool[i].next_slot = UHCI_SCHED_NONE;
            g_qh_pool[i].prev_slot = UHCI_SCHED_NONE;
            return i;
        }
    }
    return UHCI_SCHED_NONE;
}

WASM_EXPORT
uint32_t uhci_sched_insert_qh(uint32_t first_slot, uint32_t link_slot) {
    UhciQhNode *first;
    UhciQhNode *link;
    uint32_t next_slot;

    if (first_slot >= UHCI_SCHED_MAX_QH || link_slot >= UHCI_SCHED_MAX_QH) {
        return 0U;
    }
    if (first_slot == link_slot) {
        return 0U;
    }

    first = &g_qh_pool[first_slot];
    link = &g_qh_pool[link_slot];
    if (first->used == 0U || link->used == 0U) {
        return 0U;
    }
    if ((link->flags & UHCI_QH_FLAG_IN_SCHEDULE) != 0U) {
        return 0U;
    }

    /* UhciInsertQh: splice link right after first */
    next_slot = first->next_slot;
    link->hlink = first->hlink;
    link->next_slot = next_slot;
    link->prev_slot = first_slot;

    if (next_slot != UHCI_SCHED_NONE && next_slot < UHCI_SCHED_MAX_QH) {
        g_qh_pool[next_slot].prev_slot = link_slot;
    } else if (g_bulk_qh_phys != 0U &&
               (link->hlink & ~UHCI_LINK_FLAGS_MASK) == g_bulk_qh_phys) {
        g_last_bulk_slot = link_slot;
    }

    first->hlink = uhci_qh_link_encode(link->phys_addr, 1U, 0U);
    first->next_slot = link_slot;
    link->flags |= UHCI_QH_FLAG_IN_SCHEDULE;
    return 1U;
}

WASM_EXPORT
uint32_t uhci_sched_unlink_qh(uint32_t slot) {
    UhciQhNode *qh;
    uint32_t prev_slot;
    uint32_t next_slot;

    if (slot >= UHCI_SCHED_MAX_QH) {
        return 0U;
    }
    qh = &g_qh_pool[slot];
    if (qh->used == 0U) {
        return 0U;
    }
    /* Guard against double-unlink just like UhciUnlinkQh */
    if (qh->next_slot == slot && qh->prev_slot == slot) {
        return 1U;
    }
    if ((qh->flags & UHCI_QH_FLAG_IN_SCHEDULE) == 0U) {
        return 0U;
    }

    prev_slot = qh->prev_slot;
    next_slot = qh->next_slot;

    if (g_last_bulk_slot == slot) {
        g_last_bulk_slot = prev_slot;
    }

    if (prev_slot != UHCI_SCHED_NONE && prev_slot < UHCI_SCHED_MAX_QH) {
        g_qh_pool[prev_slot].hlink = qh->hlink;
        g_qh_pool[prev_slot].next_slot = next_slot;
    }
    if (next_slot != UHCI_SCHED_NONE && next_slot < UHCI_SCHED_MAX_QH) {
        g_qh_pool[next_slot].prev_slot = prev_slot;
    }

    /* Self-link prevents double-unlink corruption (async.c:182) */
    qh->next_slot = slot;
    qh->prev_slot = slot;
    qh->flags &= ~UHCI_QH_FLAG_IN_SCHEDULE;
    qh->flags |= UHCI_QH_FLAG_QH_REMOVED;
    return 1U;
}

WASM_EXPORT
uint32_t uhci_sched_get_hlink(uint32_t slot) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return UHCI_LINK_TERMINATE;
    }
    return g_qh_pool[slot].hlink;
}

WASM_EXPORT
void uhci_sched_set_hlink(uint32_t slot, uint32_t hlink) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return;
    }
    g_qh_pool[slot].hlink = hlink;
}

WASM_EXPORT
uint32_t uhci_sched_get_vlink(uint32_t slot) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return UHCI_LINK_TERMINATE;
    }
    return g_qh_pool[slot].vlink;
}

WASM_EXPORT
void uhci_sched_set_vlink(uint32_t slot, uint32_t vlink) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return;
    }
    g_qh_pool[slot].vlink = vlink;
}

WASM_EXPORT
uint32_t uhci_sched_get_next(uint32_t slot) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return UHCI_SCHED_NONE;
    }
    return g_qh_pool[slot].next_slot;
}

WASM_EXPORT
uint32_t uhci_sched_get_prev(uint32_t slot) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return UHCI_SCHED_NONE;
    }
    return g_qh_pool[slot].prev_slot;
}

WASM_EXPORT
uint32_t uhci_sched_get_flags(uint32_t slot) {
    if (slot >= UHCI_SCHED_MAX_QH) {
        return 0U;
    }
    return g_qh_pool[slot].flags;
}

WASM_EXPORT
uint32_t uhci_sched_get_last_bulk(void) {
    return g_last_bulk_slot;
}

WASM_EXPORT
uint32_t uhci_sched_get_control_phys(void) {
    return g_control_qh_phys;
}

/* ---- 1024-entry frame list index / interval walker ---- */

WASM_EXPORT
uint32_t uhci_actual_frame(uint32_t frame) {
    return UHCI_ACTUAL_FRAME(frame);
}

WASM_EXPORT
uint32_t uhci_round_interval_pow2(uint32_t interval_ms) {
    /* Round polling interval in [1..1024] down to largest power of 2 <= interval_ms */
    uint32_t p = 1U;
    if (interval_ms <= 1U) {
        return 1U;
    }
    if (interval_ms >= UHCI_MAX_FRAME) {
        return UHCI_MAX_FRAME;
    }
    while ((p << 1) <= interval_ms) {
        p <<= 1;
    }
    return p;
}

WASM_EXPORT
uint32_t uhci_int_qh_index(uint32_t interval_ms) {
    /*
     * UHCI supports interrupt QH buckets at 1, 2, 4, 8, 16, 32 ms
     * (usbuhci.h MAX_INTERVAL = 32, QH_INTERRUPT_INDEX(x) = x - 1).
     */
    uint32_t p = uhci_round_interval_pow2(interval_ms);
    if (p > UHCI_MAX_INTERVAL) {
        p = UHCI_MAX_INTERVAL;
    }
    return p - 1U;
}

WASM_EXPORT
uint32_t uhci_int_qh_parent(uint32_t qh_idx) {
    if (qh_idx >= UHCI_NO_INTERRUPT_QH_LISTS) {
        return 0U;
    }
    return (uint32_t)g_next_qh[qh_idx];
}

WASM_EXPORT
uint32_t uhci_frame_list_qh_idx(uint32_t frame) {
    /* usbuhci.c line 522: QH_INTERRUPT_32ms + MAX_INTERVAL_MASK(i) */
    return UHCI_QH_INTERRUPT_32MS + (frame & 0x1FU);
}

WASM_EXPORT
uint32_t uhci_frame_interval_count(uint32_t interval_ms) {
    uint32_t p = uhci_round_interval_pow2(interval_ms);
    return UHCI_MAX_FRAME / p;
}

WASM_EXPORT
uint32_t uhci_frame_interval_walk(
    uint32_t interval_ms,
    uint32_t start_offset,
    uint32_t out_slots_ptr,
    uint32_t max_out
) {
    uint32_t p = uhci_round_interval_pow2(interval_ms);
    uint32_t slot = start_offset & (p - 1U);
    uint32_t written = 0U;
    uint8_t *out = (uint8_t *)(uintptr_t)out_slots_ptr;

    while (slot < UHCI_MAX_FRAME && written < max_out) {
        write_u32_le(out + (written << 2), slot);
        written++;
        slot += p;
    }
    return written;
}

WASM_EXPORT
void uhci_frame_list_init(uint32_t int_qh_base_phys) {
    /*
     * Mirrors usbuhci.c:521-522: each of the 1024 frame list entries points
     * to InterruptQueueHeads[QH_INTERRUPT_32ms + (i & 31)] with QHTDSelect=1.
     */
    uint32_t i;
    uint32_t base = int_qh_base_phys & UHCI_LINK_ADDR_MASK;
    for (i = 0U; i < UHCI_MAX_FRAME; i++) {
        uint32_t qh_idx = UHCI_QH_INTERRUPT_32MS + (i & 0x1FU);
        uint32_t phys = base + (qh_idx << 6); /* sizeof(HCD_QUEUEHEAD_DESCRIPTOR) == 64 */
        g_frame_list[i] = uhci_qh_link_encode(phys, 1U, 0U);
    }
}

WASM_EXPORT
uint32_t uhci_frame_list_get(uint32_t frame) {
    return g_frame_list[UHCI_ACTUAL_FRAME(frame)];
}

/* ---- UHCI PORTSC (0x10/0x12) -> RH_PORT_STATUS translator (roothub.c) ---- */

WASM_EXPORT
uint32_t uhci_portsc_to_rh_status(
    uint32_t portsc,
    uint32_t is_piix4,
    uint32_t port_in_reset,
    uint32_t suspend_change,
    uint32_t reset_change
) {
    uint32_t status = 0U;
    uint32_t enabled = (portsc & UHCI_PORTSC_PED) != 0U;
    uint32_t suspended = (portsc & UHCI_PORTSC_SUSPEND) != 0U;
    uint32_t overcurrent = (portsc & UHCI_PORTSC_OVERCURRENT) != 0U;

    if ((portsc & UHCI_PORTSC_CCS) != 0U) {
        status |= RH_PS_CONNECTED;
    }
    if (enabled) {
        status |= RH_PS_ENABLED;
    }
    /* roothub.c:244-248: only report suspended if port is also enabled */
    if (suspended && enabled) {
        status |= RH_PS_SUSPENDED;
    }
    if (is_piix4 != 0U) {
        if (overcurrent) {
            status |= RH_PS_OVERCURRENT;
        } else {
            status |= RH_PS_POWER_ON;
        }
        if ((portsc & UHCI_PORTSC_OVERCURRENT_CHG) != 0U) {
            status |= RH_PS_OVERCURRENT_CHANGE;
        }
    } else {
        status |= RH_PS_POWER_ON;
    }
    if ((portsc & UHCI_PORTSC_RESET) != 0U) {
        status |= RH_PS_RESET;
    }
    if ((portsc & UHCI_PORTSC_LOW_SPEED) != 0U) {
        status |= RH_PS_LOW_SPEED;
    }
    /* HighSpeed is always 0 for UHCI 1.1 */

    if (port_in_reset == 0U) {
        if ((portsc & UHCI_PORTSC_CSC) != 0U) {
            status |= RH_PS_CONNECT_CHANGE;
        }
        if ((portsc & UHCI_PORTSC_PEDC) != 0U) {
            status |= RH_PS_ENABLE_CHANGE;
        }
    }
    /* Emulated change bits from DEVICE_DATA (roothub.c:273-279) */
    if (suspend_change != 0U) {
        status |= RH_PS_SUSPEND_CHANGE;
    }
    if (reset_change != 0U) {
        status |= RH_PS_RESET_CHANGE;
    }
    return status;
}

WASM_EXPORT
uint32_t uhci_portsc_line_status(uint32_t portsc) {
    return (portsc & UHCI_PORTSC_LS_MASK) >> UHCI_PORTSC_LS_SHIFT;
}

WASM_EXPORT
uint32_t uhci_portsc_resume_detect(uint32_t portsc) {
    return ((portsc & UHCI_PORTSC_RD) != 0U) ? 1U : 0U;
}

WASM_EXPORT
uint32_t uhci_portsc_mask_change_bits(uint32_t portsc) {
    /* MASK_CHANGE_BITS(p) in usbuhci.h: clear PEDC (bit 3) and CSC (bit 1) */
    return portsc & ~(UHCI_PORTSC_CSC | UHCI_PORTSC_PEDC);
}

WASM_EXPORT
uint32_t uhci_portsc_set_enable(uint32_t portsc, uint32_t enable) {
    /* UhciRHPortEnable in roothub.c:150-156 */
    uint32_t v = uhci_portsc_mask_change_bits(portsc);
    if (enable != 0U) {
        v |= UHCI_PORTSC_PED;
    } else {
        v &= ~UHCI_PORTSC_PED;
    }
    return v;
}

WASM_EXPORT
uint32_t uhci_rh_get_status(void) {
    return USB_GETSTATUS_SELF_POWERED;
}

WASM_EXPORT
uint32_t uhci_rh_get_hub_chars(uint32_t is_piix4) {
    /*
     * Mirrors UhciRHGetRootHubData() in roothub.c:71-85:
     *   PowerSwitchType (bits 0..1) = 3 (no power switching)
     *   CompoundDevice  (bit 2)     = 0
     *   OverCurrentProt (bits 3..4) = 1 for PIIX4, 3 (11b masked to 2 bits) otherwise
     */
    uint32_t chars = 0x0003U;
    uint32_t ocp = (is_piix4 != 0U) ? 1U : 3U;
    chars |= (ocp << 3);
    return chars;
}

WASM_EXPORT
uint32_t uhci_rh_get_num_ports(void) {
    return UHCI_NUMBER_PORTS;
}
