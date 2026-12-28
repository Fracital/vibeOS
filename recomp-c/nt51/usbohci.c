/*
 * NT 5.1 (Windows XP SP1) USB 1.1 OHCI Miniport Driver (usbohci.sys /
 * drivers/wdm/usb/hcd/miniport/usbohci) core ED/GTD descriptor encode/decode,
 * transfer length calculation across 4 KiB page boundaries, OHCI condition
 * code to USBD_STATUS mapping, 32-entry interrupt balance tree slot selector,
 * root hub port status translation, and 32-bit frame number helpers ported to
 * freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/usb/hcd/miniport/usbohci/openhci.h:
 *       OHCI_PAGE_SIZE (0x1000), OHCI_PAGE_SIZE_MASK (0x0FFF),
 *       HcEDControl_* masks/shifts, HcEDDirection_*,
 *       HcEDHeadP_FLAGS/HALT/CARRY,
 *       HcTDControl_* masks/shifts, HcTDDirection_*, HcTDIntDelay_*,
 *       HcTDToggle_*, HcCC_* (0x0..0xE),
 *       HcRhPS_* status/change bits and HcRhPS_RESERVED,
 *       HCCA_BLOCK (256 bytes, HccaInterruptTable[32]).
 *   - drivers/wdm/usb/hcd/miniport/usbohci/usbohci.h:
 *       ED_INTERRUPT_1ms (0), ED_INTERRUPT_2ms (1), ED_INTERRUPT_4ms (3),
 *       ED_INTERRUPT_8ms (7), ED_INTERRUPT_16ms (15), ED_INTERRUPT_32ms (31),
 *       ED_CONTROL (63), ED_BULK (64), NO_ED_LISTS (65), ED_EOF (0xFF).
 *   - drivers/wdm/usb/hcd/miniport/usbohci/usbohci.c:
 *       nextIdxTable[63] and Hcca32msOffsets[32] (lines 350-445).
 *   - drivers/wdm/usb/hcd/miniport/usbohci/async.c:
 *       OHCI_OpenInterruptEndpoint() periodTable[8] (lines 528-537),
 *       OHCI_ProcessDoneAsyncTd() page-crossing remaining-byte formula
 *       (lines 997-1007) and condition code mapping (line 1037).
 *   - drivers/wdm/usb/hcd/miniport/usbohci/int.c:
 *       OHCI_InterruptService() frame number overflow update (lines 83-85),
 *       OHCI_Get32BitFrameNumber() (lines 236-243).
 *   - drivers/wdm/usb/hcd/miniport/usbohci/roothub.c:
 *       OHCI_RH_GetPortStatus() AMD K7 validation check (line 195) and
 *       RH_PORT_STATUS mapping note (lines 182-184).
 *   - drivers/wdm/usb/hcd/usbport/usbport.h:
 *       PORT_STATUS_CONNECT..PORT_STATUS_LOW_SPEED (lines 1146-1152).
 *   - public/sdk/inc/usb.h:
 *       USBD_STATUS_SUCCESS (0x00000000L), USBD_STATUS_CRC (0xC0000001L) ..
 *       USBD_STATUS_BUFFER_UNDERRUN (0xC000000DL),
 *       USBD_STATUS_NOT_ACCESSED (0xC000000FL).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- OHCI page constants (openhci.h) ---- */

#define OHCI_PAGE_SIZE              0x1000U
#define OHCI_PAGE_SIZE_MASK         0x0FFFU

/* ---- Endpoint Descriptor Control DWORD (openhci.h) ---- */

#define HcEDControl_FA_MASK         0x0000007FU
#define HcEDControl_FA_SHIFT        0U
#define HcEDControl_EN_MASK         0x00000780U
#define HcEDControl_EN_SHIFT        7U
#define HcEDControl_DIR_MASK        0x00001800U
#define HcEDControl_DIR_SHIFT       11U
#define HcEDControl_DIR_DEFER       0x00000000U
#define HcEDControl_DIR_OUT         0x00000800U
#define HcEDControl_DIR_IN          0x00001000U
#define HcEDControl_LOWSPEED        0x00002000U
#define HcEDControl_SKIP            0x00004000U
#define HcEDControl_ISOCH           0x00008000U
#define HcEDControl_MPS_MASK        0x07FF0000U
#define HcEDControl_MPS_SHIFT       16U

#define HcEDHeadP_FLAGS             0x0000000FU
#define HcEDHeadP_HALT              0x00000001U
#define HcEDHeadP_CARRY             0x00000002U
#define HcED_PTR_MASK               0xFFFFFFF0U

/* ---- General Transfer Descriptor Control DWORD (openhci.h) ---- */

#define HcTDControl_SHORT_XFER_OK          0x00040000U
#define HcTDControl_SHORT_XFER_OK_SHIFT    18U
#define HcTDControl_DIR_MASK               0x00180000U
#define HcTDControl_DIR_SHIFT              19U
#define HcTDControl_INT_DELAY_MASK         0x00E00000U
#define HcTDControl_INT_DELAY_SHIFT        21U
#define HcTDControl_TOGGLE_MASK            0x03000000U
#define HcTDControl_TOGGLE_SHIFT           24U
#define HcTDControl_ERROR_COUNT_MASK       0x0C000000U
#define HcTDControl_ERROR_COUNT_SHIFT      26U
#define HcTDControl_CONDITION_CODE_MASK    0xF0000000U
#define HcTDControl_CONDITION_CODE_SHIFT   28U

/* ---- OHCI Condition Codes (openhci.h) ---- */

#define HcCC_NoError                0x0U
#define HcCC_CRC                    0x1U
#define HcCC_BitStuffing            0x2U
#define HcCC_DataToggleMismatch     0x3U
#define HcCC_Stall                  0x4U
#define HcCC_DeviceNotResponding    0x5U
#define HcCC_PIDCheckFailure        0x6U
#define HcCC_UnexpectedPID          0x7U
#define HcCC_DataOverrun            0x8U
#define HcCC_DataUnderrun           0x9U
#define HcCC_BufferOverrun          0xCU
#define HcCC_BufferUnderrun         0xDU
#define HcCC_NotAccessed            0xEU
#define HcCC_NotAccessedAlt         0xFU

/* ---- USBD_STATUS codes (public/sdk/inc/usb.h) ---- */

#define USBD_STATUS_SUCCESS               0x00000000U
#define USBD_STATUS_ERROR_BASE            0xC0000000U
#define USBD_STATUS_CRC                   0xC0000001U
#define USBD_STATUS_BTSTUFF               0xC0000002U
#define USBD_STATUS_DATA_TOGGLE_MISMATCH  0xC0000003U
#define USBD_STATUS_STALL_PID             0xC0000004U
#define USBD_STATUS_DEV_NOT_RESPONDING    0xC0000005U
#define USBD_STATUS_PID_CHECK_FAILURE     0xC0000006U
#define USBD_STATUS_UNEXPECTED_PID        0xC0000007U
#define USBD_STATUS_DATA_OVERRUN          0xC0000008U
#define USBD_STATUS_DATA_UNDERRUN         0xC0000009U
#define USBD_STATUS_RESERVED1             0xC000000AU
#define USBD_STATUS_RESERVED2             0xC000000BU
#define USBD_STATUS_BUFFER_OVERRUN        0xC000000CU
#define USBD_STATUS_BUFFER_UNDERRUN       0xC000000DU
#define USBD_STATUS_NOT_ACCESSED          0xC000000FU

/* ---- Static ED list indices (usbohci.h) ---- */

#define ED_INTERRUPT_1ms            0U
#define ED_INTERRUPT_2ms            1U
#define ED_INTERRUPT_4ms            3U
#define ED_INTERRUPT_8ms            7U
#define ED_INTERRUPT_16ms           15U
#define ED_INTERRUPT_32ms           31U
#define ED_CONTROL                  63U
#define ED_BULK                     64U
#define ED_INT_NODE_COUNT           63U
#define ED_EOF                      0xFFU

/* ---- Root Hub Port Status bits (openhci.h / usbport.h) ---- */

#define HcRhPS_CurrentConnectStatus          0x00000001U
#define HcRhPS_PortEnableStatus              0x00000002U
#define HcRhPS_PortSuspendStatus             0x00000004U
#define HcRhPS_PortOverCurrentIndicator      0x00000008U
#define HcRhPS_PortResetStatus               0x00000010U
#define HcRhPS_PortPowerStatus               0x00000100U
#define HcRhPS_LowSpeedDeviceAttached        0x00000200U
#define HcRhPS_ConnectStatusChange           0x00010000U
#define HcRhPS_PortEnableStatusChange        0x00020000U
#define HcRhPS_PortSuspendStatusChange       0x00040000U
#define HcRhPS_OverCurrentIndicatorChange    0x00080000U
#define HcRhPS_PortResetStatusChange         0x00100000U

#define HcRhPS_STATUS_MASK ( \
    HcRhPS_CurrentConnectStatus | \
    HcRhPS_PortEnableStatus | \
    HcRhPS_PortSuspendStatus | \
    HcRhPS_PortOverCurrentIndicator | \
    HcRhPS_PortResetStatus | \
    HcRhPS_PortPowerStatus | \
    HcRhPS_LowSpeedDeviceAttached)

#define HcRhPS_CHANGE_MASK ( \
    HcRhPS_ConnectStatusChange | \
    HcRhPS_PortEnableStatusChange | \
    HcRhPS_PortSuspendStatusChange | \
    HcRhPS_OverCurrentIndicatorChange | \
    HcRhPS_PortResetStatusChange)

#define HcRhPS_RESERVED (~(HcRhPS_STATUS_MASK | HcRhPS_CHANGE_MASK))

/* ---- Static interrupt tree tables (usbohci.c lines 350-445) ---- */

static const uint8_t g_next_idx_table[ED_INT_NODE_COUNT] = {
    /* 0..7 */
    0xFFU, 0U, 0U, 1U, 1U, 2U, 2U, 3U,
    /* 8..15 */
    3U, 4U, 4U, 5U, 5U, 6U, 6U, 7U,
    /* 16..23 */
    7U, 8U, 8U, 9U, 9U, 10U, 10U, 11U,
    /* 24..31 */
    11U, 12U, 12U, 13U, 13U, 14U, 14U, 15U,
    /* 32..39 */
    15U, 16U, 16U, 17U, 17U, 18U, 18U, 19U,
    /* 40..47 */
    19U, 20U, 20U, 21U, 21U, 22U, 22U, 23U,
    /* 48..55 */
    23U, 24U, 24U, 25U, 25U, 26U, 26U, 27U,
    /* 56..62 */
    27U, 28U, 28U, 29U, 29U, 30U, 30U
};

static const uint8_t g_hcca_32ms_offsets[32] = {
    0U, 16U, 8U, 24U, 4U, 20U, 12U, 28U,
    2U, 18U, 10U, 26U, 6U, 22U, 14U, 30U,
    1U, 17U, 9U, 25U, 5U, 21U, 13U, 29U,
    3U, 19U, 11U, 27U, 7U, 23U, 15U, 31U
};

/* Allocated bandwidth per interrupt ED node (static to avoid stack pressure). */
static uint32_t g_int_node_bw[ED_INT_NODE_COUNT];

/* Static 16-byte descriptor scratch buffer for callers without linear memory alloc. */
static uint8_t g_desc_buf[16];

/* ---- Freestanding little-endian helpers (no memcpy/memset) ---- */

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

WASM_EXPORT
uint32_t ohci_get_desc_buf(void) {
    return (uint32_t)(uintptr_t)g_desc_buf;
}

/* ---- 16-byte OHCI Endpoint Descriptor (ED) encode/decode ---- */

WASM_EXPORT
uint32_t ohci_ed_encode_control(
    uint8_t fa,
    uint8_t en,
    uint8_t dir,
    uint8_t low_speed,
    uint8_t skip,
    uint8_t format_iso,
    uint32_t mps
) {
    uint32_t ctrl = 0U;
    ctrl |= ((uint32_t)fa << HcEDControl_FA_SHIFT) & HcEDControl_FA_MASK;
    ctrl |= ((uint32_t)en << HcEDControl_EN_SHIFT) & HcEDControl_EN_MASK;
    ctrl |= ((uint32_t)dir << HcEDControl_DIR_SHIFT) & HcEDControl_DIR_MASK;
    if (low_speed) {
        ctrl |= HcEDControl_LOWSPEED;
    }
    if (skip) {
        ctrl |= HcEDControl_SKIP;
    }
    if (format_iso) {
        ctrl |= HcEDControl_ISOCH;
    }
    ctrl |= (mps << HcEDControl_MPS_SHIFT) & HcEDControl_MPS_MASK;
    return ctrl;
}

WASM_EXPORT
uint32_t ohci_ed_get_fa(uint32_t ctrl) {
    return (ctrl & HcEDControl_FA_MASK) >> HcEDControl_FA_SHIFT;
}

WASM_EXPORT
uint32_t ohci_ed_get_en(uint32_t ctrl) {
    return (ctrl & HcEDControl_EN_MASK) >> HcEDControl_EN_SHIFT;
}

WASM_EXPORT
uint32_t ohci_ed_get_dir(uint32_t ctrl) {
    return (ctrl & HcEDControl_DIR_MASK) >> HcEDControl_DIR_SHIFT;
}

WASM_EXPORT
uint32_t ohci_ed_get_low_speed(uint32_t ctrl) {
    return (ctrl & HcEDControl_LOWSPEED) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ohci_ed_get_skip(uint32_t ctrl) {
    return (ctrl & HcEDControl_SKIP) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ohci_ed_get_format_iso(uint32_t ctrl) {
    return (ctrl & HcEDControl_ISOCH) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ohci_ed_get_mps(uint32_t ctrl) {
    return (ctrl & HcEDControl_MPS_MASK) >> HcEDControl_MPS_SHIFT;
}

WASM_EXPORT
uint32_t ohci_ed_encode_headp(uint32_t ptr, uint8_t halted, uint8_t toggle_carry) {
    uint32_t headp = ptr & HcED_PTR_MASK;
    if (halted) {
        headp |= HcEDHeadP_HALT;
    }
    if (toggle_carry) {
        headp |= HcEDHeadP_CARRY;
    }
    return headp;
}

WASM_EXPORT
uint32_t ohci_ed_get_headp_ptr(uint32_t headp) {
    return headp & HcED_PTR_MASK;
}

WASM_EXPORT
uint32_t ohci_ed_get_halted(uint32_t headp) {
    return (headp & HcEDHeadP_HALT) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ohci_ed_get_toggle_carry(uint32_t headp) {
    return (headp & HcEDHeadP_CARRY) ? 1U : 0U;
}

WASM_EXPORT
void ohci_ed_encode_buf(
    uint8_t *out,
    uint32_t ctrl,
    uint32_t tailp,
    uint32_t headp,
    uint32_t next_ed
) {
    write_le32(out + 0, ctrl);
    write_le32(out + 4, tailp & HcED_PTR_MASK);
    write_le32(out + 8, headp);
    write_le32(out + 12, next_ed & HcED_PTR_MASK);
}

WASM_EXPORT
uint32_t ohci_ed_decode_word(const uint8_t *in, uint8_t word_index) {
    if (word_index >= 4U) {
        return 0U;
    }
    return read_le32(in + ((uint32_t)word_index << 2));
}

/* ---- 16-byte OHCI General Transfer Descriptor (GTD) encode/decode ---- */

WASM_EXPORT
uint32_t ohci_gtd_encode_control(
    uint8_t buffer_rounding,
    uint8_t dp,
    uint8_t di,
    uint8_t toggle,
    uint8_t error_count,
    uint8_t cc
) {
    uint32_t ctrl = 0U;
    if (buffer_rounding) {
        ctrl |= HcTDControl_SHORT_XFER_OK;
    }
    ctrl |= ((uint32_t)dp << HcTDControl_DIR_SHIFT) & HcTDControl_DIR_MASK;
    ctrl |= ((uint32_t)di << HcTDControl_INT_DELAY_SHIFT) & HcTDControl_INT_DELAY_MASK;
    ctrl |= ((uint32_t)toggle << HcTDControl_TOGGLE_SHIFT) & HcTDControl_TOGGLE_MASK;
    ctrl |= ((uint32_t)error_count << HcTDControl_ERROR_COUNT_SHIFT) & HcTDControl_ERROR_COUNT_MASK;
    ctrl |= ((uint32_t)cc << HcTDControl_CONDITION_CODE_SHIFT) & HcTDControl_CONDITION_CODE_MASK;
    return ctrl;
}

WASM_EXPORT
uint32_t ohci_gtd_get_rounding(uint32_t ctrl) {
    return (ctrl & HcTDControl_SHORT_XFER_OK) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ohci_gtd_get_dp(uint32_t ctrl) {
    return (ctrl & HcTDControl_DIR_MASK) >> HcTDControl_DIR_SHIFT;
}

WASM_EXPORT
uint32_t ohci_gtd_get_di(uint32_t ctrl) {
    return (ctrl & HcTDControl_INT_DELAY_MASK) >> HcTDControl_INT_DELAY_SHIFT;
}

WASM_EXPORT
uint32_t ohci_gtd_get_toggle(uint32_t ctrl) {
    return (ctrl & HcTDControl_TOGGLE_MASK) >> HcTDControl_TOGGLE_SHIFT;
}

WASM_EXPORT
uint32_t ohci_gtd_get_error_count(uint32_t ctrl) {
    return (ctrl & HcTDControl_ERROR_COUNT_MASK) >> HcTDControl_ERROR_COUNT_SHIFT;
}

WASM_EXPORT
uint32_t ohci_gtd_get_cc(uint32_t ctrl) {
    return (ctrl & HcTDControl_CONDITION_CODE_MASK) >> HcTDControl_CONDITION_CODE_SHIFT;
}

WASM_EXPORT
void ohci_gtd_encode_buf(
    uint8_t *out,
    uint32_t ctrl,
    uint32_t cbp,
    uint32_t next_td,
    uint32_t be
) {
    write_le32(out + 0, ctrl);
    write_le32(out + 4, cbp);
    write_le32(out + 8, next_td & HcED_PTR_MASK);
    write_le32(out + 12, be);
}

WASM_EXPORT
uint32_t ohci_gtd_decode_word(const uint8_t *in, uint8_t word_index) {
    if (word_index >= 4U) {
        return 0U;
    }
    return read_le32(in + ((uint32_t)word_index << 2));
}

/*
 * Matches OHCI_ProcessDoneAsyncTd() in async.c lines 997-1007.
 * When CBP == 0, all bytes were transferred (or ZLP), so remaining is 0.
 * Otherwise computes remaining bytes across at most one 4 KiB page boundary.
 */
WASM_EXPORT
uint32_t ohci_gtd_remaining_len(uint32_t cbp, uint32_t be) {
    uint32_t page_cross;
    uint32_t end_off;
    uint32_t cur_off;

    if (cbp == 0U) {
        return 0U;
    }
    page_cross = ((be ^ cbp) & ~OHCI_PAGE_SIZE_MASK) ? OHCI_PAGE_SIZE : 0U;
    end_off = be & OHCI_PAGE_SIZE_MASK;
    cur_off = cbp & OHCI_PAGE_SIZE_MASK;
    return page_cross + (end_off - cur_off + 1U);
}

WASM_EXPORT
uint32_t ohci_gtd_bytes_transferred(uint32_t total_len, uint32_t cbp, uint32_t be) {
    uint32_t rem;

    if (total_len == 0U) {
        return 0U;
    }
    rem = ohci_gtd_remaining_len(cbp, be);
    if (rem >= total_len) {
        return 0U;
    }
    return total_len - rem;
}

/* ---- OHCI Condition Code -> USBD_STATUS mapping ---- */

/*
 * Matches usb.h USBD_STATUS_* constants and async.c line 1037.
 * Note: HcCC_NotAccessed (0xE and 0xF) map to USBD_STATUS_NOT_ACCESSED (0xC000000F).
 */
WASM_EXPORT
uint32_t ohci_cc_to_usbd_status(uint32_t cc) {
    switch (cc & 0x0FU) {
    case HcCC_NoError:
        return USBD_STATUS_SUCCESS;
    case HcCC_CRC:
        return USBD_STATUS_CRC;
    case HcCC_BitStuffing:
        return USBD_STATUS_BTSTUFF;
    case HcCC_DataToggleMismatch:
        return USBD_STATUS_DATA_TOGGLE_MISMATCH;
    case HcCC_Stall:
        return USBD_STATUS_STALL_PID;
    case HcCC_DeviceNotResponding:
        return USBD_STATUS_DEV_NOT_RESPONDING;
    case HcCC_PIDCheckFailure:
        return USBD_STATUS_PID_CHECK_FAILURE;
    case HcCC_UnexpectedPID:
        return USBD_STATUS_UNEXPECTED_PID;
    case HcCC_DataOverrun:
        return USBD_STATUS_DATA_OVERRUN;
    case HcCC_DataUnderrun:
        return USBD_STATUS_DATA_UNDERRUN;
    case 0xAU:
        return USBD_STATUS_RESERVED1;
    case 0xBU:
        return USBD_STATUS_RESERVED2;
    case HcCC_BufferOverrun:
        return USBD_STATUS_BUFFER_OVERRUN;
    case HcCC_BufferUnderrun:
        return USBD_STATUS_BUFFER_UNDERRUN;
    case HcCC_NotAccessed:
    case HcCC_NotAccessedAlt:
    default:
        return USBD_STATUS_NOT_ACCESSED;
    }
}

/* Raw formula directly from OHCI_ProcessDoneAsyncTd() in async.c:1037. */
WASM_EXPORT
uint32_t ohci_cc_to_usbd_status_raw(uint32_t cc) {
    uint32_t masked = cc & 0x0FU;
    if (masked == HcCC_NoError) {
        return USBD_STATUS_SUCCESS;
    }
    return masked | USBD_STATUS_ERROR_BASE;
}

/* ---- 32-entry OHCI Interrupt Balance Tree ---- */

WASM_EXPORT
void ohci_int_tree_reset(void) {
    uint32_t i;
    for (i = 0U; i < ED_INT_NODE_COUNT; i++) {
        g_int_node_bw[i] = 0U;
    }
}

WASM_EXPORT
uint32_t ohci_int_tree_next_idx(uint32_t idx) {
    if (idx >= ED_INT_NODE_COUNT) {
        return ED_EOF;
    }
    return (uint32_t)g_next_idx_table[idx];
}

WASM_EXPORT
uint32_t ohci_int_tree_hcca_offset(uint32_t slot32) {
    return (uint32_t)g_hcca_32ms_offsets[slot32 & 31U];
}

/*
 * Converts polling interval (ms) to the base StaticEDList index,
 * matching periodTable[8] in OHCI_OpenInterruptEndpoint() (async.c:528-537).
 */
WASM_EXPORT
uint32_t ohci_int_tree_period_base(uint32_t period_ms) {
    if (period_ms <= 1U) {
        return ED_INTERRUPT_1ms;
    }
    if (period_ms < 4U) {
        return ED_INTERRUPT_2ms;
    }
    if (period_ms < 8U) {
        return ED_INTERRUPT_4ms;
    }
    if (period_ms < 16U) {
        return ED_INTERRUPT_8ms;
    }
    if (period_ms < 32U) {
        return ED_INTERRUPT_16ms;
    }
    return ED_INTERRUPT_32ms;
}

static uint32_t period_slot_count(uint32_t base) {
    return base + 1U;
}

WASM_EXPORT
uint32_t ohci_int_tree_get_load(uint32_t idx) {
    uint32_t load = 0U;
    uint32_t cur = idx;
    uint32_t steps = 0U;

    while (cur < ED_INT_NODE_COUNT && steps < 8U) {
        load += g_int_node_bw[cur];
        cur = (uint32_t)g_next_idx_table[cur];
        steps++;
    }
    return load;
}

WASM_EXPORT
uint32_t ohci_int_tree_add_bw(uint32_t idx, uint32_t bw) {
    if (idx >= ED_INT_NODE_COUNT) {
        return 0U;
    }
    g_int_node_bw[idx] += bw;
    return g_int_node_bw[idx];
}

WASM_EXPORT
uint32_t ohci_int_tree_free_bw(uint32_t idx, uint32_t bw) {
    if (idx >= ED_INT_NODE_COUNT) {
        return 0U;
    }
    if (bw >= g_int_node_bw[idx]) {
        g_int_node_bw[idx] = 0U;
    } else {
        g_int_node_bw[idx] -= bw;
    }
    return g_int_node_bw[idx];
}

/*
 * Selects the least-loaded static ED index for the requested polling interval
 * (1, 2, 4, 8, 16, or 32 ms). If add_bw > 0, reserves that bandwidth on the
 * chosen node.
 */
WASM_EXPORT
uint32_t ohci_int_tree_select_slot(uint32_t period_ms, uint32_t add_bw) {
    uint32_t base = ohci_int_tree_period_base(period_ms);
    uint32_t count = period_slot_count(base);
    uint32_t best_idx = base;
    uint32_t best_load = ohci_int_tree_get_load(base);
    uint32_t i;

    for (i = 1U; i < count; i++) {
        uint32_t candidate = base + i;
        uint32_t load = ohci_int_tree_get_load(candidate);
        if (load < best_load) {
            best_load = load;
            best_idx = candidate;
        }
    }

    if (add_bw > 0U) {
        g_int_node_bw[best_idx] += add_bw;
    }
    return best_idx;
}

/* ---- HcRhPortStatus -> USB_PORT_STATUS_* & change bits ---- */

/*
 * Matches OHCI_RH_GetPortStatus() AMD K7 check (roothub.c:195).
 */
WASM_EXPORT
uint32_t ohci_rh_port_status_is_valid(uint32_t raw) {
    if (raw == 0U || (raw & HcRhPS_RESERVED) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT
uint32_t ohci_rh_port_status_bits(uint32_t raw) {
    return raw & HcRhPS_STATUS_MASK;
}

WASM_EXPORT
uint32_t ohci_rh_port_change_bits(uint32_t raw) {
    return (raw & HcRhPS_CHANGE_MASK) >> 16;
}

/*
 * As noted in roothub.c:182-184, OHCI HcRhPortStatus aligns bit-for-bit
 * with USB RH_PORT_STATUS; mask off reserved bits.
 */
WASM_EXPORT
uint32_t ohci_rh_port_status_translate(uint32_t raw) {
    return raw & (HcRhPS_STATUS_MASK | HcRhPS_CHANGE_MASK);
}

/* ---- 32-bit frame number helpers (int.c) ---- */

WASM_EXPORT
uint32_t ohci_frame_overflow_update(uint32_t frame_high_part, uint32_t hcca_frame_number) {
    uint32_t fn = hcca_frame_number & 0xFFFFU;
    return frame_high_part + (0x10000U - (0x8000U & (fn ^ frame_high_part)));
}

WASM_EXPORT
uint32_t ohci_get_32bit_frame_number(uint32_t frame_high_part, uint32_t hcca_frame_number) {
    uint32_t fn = hcca_frame_number & 0xFFFFU;
    return ((fn & 0x7FFFU) | frame_high_part) + ((fn ^ frame_high_part) & 0x8000U);
}
