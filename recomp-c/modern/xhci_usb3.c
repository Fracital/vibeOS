/*
 * Standalone freestanding wasm32 Intel xHCI 1.1/1.2 USB 3.x wire, register,
 * TRB, context, and transfer ring codec.
 *
 * Implements Intel eXtensible Host Controller Interface (xHCI) Revision 1.1/1.2:
 *   - Capability registers (CAPLENGTH, HCIVERSION, HCSPARAMS1/2/3,
 *     HCCPARAMS1/2, DBOFF, RTSOFF).
 *   - Operational and PORTSC registers (USBCMD, USBSTS, PAGESIZE, DNCTRL,
 *     CRCR, DCBAAP, CONFIG, PORTSC with RW1C write semantics).
 *   - Generic 16-byte TRB encode/decode and control/status field accessors.
 *   - Specific TRB builders/parsers: Normal, Setup Stage, Data Stage,
 *     Status Stage, Link, Enable Slot, Address Device, Configure Endpoint,
 *     Transfer Event, Command Completion Event.
 *   - 32-byte Slot Context and 32-byte Endpoint Context encode/decode.
 *   - Transfer ring producer enqueue with wrap-around Link TRB cycle toggle.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp or libgcc __multi3 emitted.
 *   - All 8-bit exported parameters use uint8_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define XHCI_MODULE_VERSION 0x00010001u

/* ---- Capability register offsets (from MMIO base) ---- */

#define XHCI_CAP_CAPLENGTH   0x00u
#define XHCI_CAP_HCIVERSION  0x02u
#define XHCI_CAP_HCSPARAMS1  0x04u
#define XHCI_CAP_HCSPARAMS2  0x08u
#define XHCI_CAP_HCSPARAMS3  0x0Cu
#define XHCI_CAP_HCCPARAMS1  0x10u
#define XHCI_CAP_DBOFF       0x14u
#define XHCI_CAP_RTSOFF      0x18u
#define XHCI_CAP_HCCPARAMS2  0x1Cu
#define XHCI_CAP_SIZE        0x20u

/* HCCPARAMS1 bits */
#define XHCI_HCC1_AC64       (1u << 0)
#define XHCI_HCC1_BNC        (1u << 1)
#define XHCI_HCC1_CSZ        (1u << 2)
#define XHCI_HCC1_PPC        (1u << 3)
#define XHCI_HCC1_PIND       (1u << 4)
#define XHCI_HCC1_LHRC       (1u << 5)
#define XHCI_HCC1_LTC        (1u << 6)
#define XHCI_HCC1_NSS        (1u << 7)
#define XHCI_HCC1_PAE        (1u << 8)
#define XHCI_HCC1_SPC        (1u << 9)
#define XHCI_HCC1_SEC        (1u << 10)
#define XHCI_HCC1_CFC        (1u << 11)

/* ---- Operational register offsets (from cap_base + CAPLENGTH) ---- */

#define XHCI_OP_USBCMD       0x00u
#define XHCI_OP_USBSTS       0x04u
#define XHCI_OP_PAGESIZE     0x08u
#define XHCI_OP_DNCTRL       0x14u
#define XHCI_OP_CRCR_LO      0x18u
#define XHCI_OP_CRCR_HI      0x1Cu
#define XHCI_OP_DCBAAP_LO    0x30u
#define XHCI_OP_DCBAAP_HI    0x34u
#define XHCI_OP_CONFIG       0x38u
#define XHCI_OP_PORTSC_BASE  0x400u
#define XHCI_OP_PORT_STRIDE  0x10u

/* USBCMD bits */
#define XHCI_USBCMD_RS       (1u << 0)
#define XHCI_USBCMD_HCRST    (1u << 1)
#define XHCI_USBCMD_INTE     (1u << 2)
#define XHCI_USBCMD_HSEE     (1u << 3)
#define XHCI_USBCMD_LHCRST   (1u << 7)
#define XHCI_USBCMD_CSS      (1u << 8)
#define XHCI_USBCMD_CRS      (1u << 9)
#define XHCI_USBCMD_EWE      (1u << 10)
#define XHCI_USBCMD_EU3S     (1u << 11)

/* USBSTS bits */
#define XHCI_USBSTS_HCH      (1u << 0)
#define XHCI_USBSTS_HSE      (1u << 2)
#define XHCI_USBSTS_EINT     (1u << 3)
#define XHCI_USBSTS_PCD      (1u << 4)
#define XHCI_USBSTS_SSS      (1u << 8)
#define XHCI_USBSTS_RSS      (1u << 9)
#define XHCI_USBSTS_SRE      (1u << 10)
#define XHCI_USBSTS_CNR      (1u << 11)
#define XHCI_USBSTS_HCE      (1u << 12)
#define XHCI_USBSTS_RW1C_MASK \
    (XHCI_USBSTS_HSE | XHCI_USBSTS_EINT | XHCI_USBSTS_PCD | XHCI_USBSTS_SRE)

/* PORTSC bits */
#define XHCI_PORTSC_CCS      (1u << 0)
#define XHCI_PORTSC_PED      (1u << 1)
#define XHCI_PORTSC_OCA      (1u << 3)
#define XHCI_PORTSC_PR       (1u << 4)
#define XHCI_PORTSC_PLS_SHIFT 5u
#define XHCI_PORTSC_PLS_MASK (0xFu << 5)
#define XHCI_PORTSC_PP       (1u << 9)
#define XHCI_PORTSC_SPEED_SHIFT 10u
#define XHCI_PORTSC_SPEED_MASK  (0xFu << 10)
#define XHCI_PORTSC_PIC_SHIFT   14u
#define XHCI_PORTSC_PIC_MASK    (0x3u << 14)
#define XHCI_PORTSC_LWS      (1u << 16)
#define XHCI_PORTSC_CSC      (1u << 17)
#define XHCI_PORTSC_PEC      (1u << 18)
#define XHCI_PORTSC_WRC      (1u << 19)
#define XHCI_PORTSC_OCC      (1u << 20)
#define XHCI_PORTSC_PRC      (1u << 21)
#define XHCI_PORTSC_PLC      (1u << 22)
#define XHCI_PORTSC_CEC      (1u << 23)
#define XHCI_PORTSC_CAS      (1u << 24)
#define XHCI_PORTSC_WCE      (1u << 25)
#define XHCI_PORTSC_WDE      (1u << 26)
#define XHCI_PORTSC_WOE      (1u << 27)
#define XHCI_PORTSC_DR       (1u << 30)
#define XHCI_PORTSC_WPR      (1u << 31)

#define XHCI_PORTSC_RW1C_MASK \
    (XHCI_PORTSC_PED | XHCI_PORTSC_CSC | XHCI_PORTSC_PEC | XHCI_PORTSC_WRC | \
     XHCI_PORTSC_OCC | XHCI_PORTSC_PRC | XHCI_PORTSC_PLC | XHCI_PORTSC_CEC)

#define XHCI_PORTSC_RO_MASK \
    (XHCI_PORTSC_CCS | XHCI_PORTSC_OCA | XHCI_PORTSC_SPEED_MASK | \
     XHCI_PORTSC_CAS | XHCI_PORTSC_DR)

#define XHCI_PORTSC_RW_MASK \
    (XHCI_PORTSC_PP | XHCI_PORTSC_PIC_MASK | XHCI_PORTSC_WCE | \
     XHCI_PORTSC_WDE | XHCI_PORTSC_WOE)

/* Port speed IDs (Protocol Speed ID Values) */
#define XHCI_SPEED_FULL       1u
#define XHCI_SPEED_LOW        2u
#define XHCI_SPEED_HIGH       3u
#define XHCI_SPEED_SUPER      4u
#define XHCI_SPEED_SUPER_PLUS 5u

/* ---- TRB size, control flags, and types ---- */

#define XHCI_TRB_SIZE         16u
#define XHCI_CTX_SIZE         32u

#define XHCI_TRB_CTRL_CYCLE   (1u << 0)
#define XHCI_TRB_CTRL_ENT     (1u << 1)
#define XHCI_TRB_CTRL_TC      (1u << 1)
#define XHCI_TRB_CTRL_ISP     (1u << 2)
#define XHCI_TRB_CTRL_ED      (1u << 2)
#define XHCI_TRB_CTRL_NS      (1u << 3)
#define XHCI_TRB_CTRL_CH      (1u << 4)
#define XHCI_TRB_CTRL_IOC     (1u << 5)
#define XHCI_TRB_CTRL_IDT     (1u << 6)
#define XHCI_TRB_CTRL_BSR     (1u << 9)
#define XHCI_TRB_CTRL_DC      (1u << 9)
#define XHCI_TRB_CTRL_TYPE_SHIFT 10u
#define XHCI_TRB_CTRL_TYPE_MASK  (0x3Fu << 10)
#define XHCI_TRB_CTRL_DIR     (1u << 16)
#define XHCI_TRB_CTRL_TRT_SHIFT  16u
#define XHCI_TRB_CTRL_TRT_MASK   (0x3u << 16)
#define XHCI_TRB_CTRL_EPID_SHIFT 16u
#define XHCI_TRB_CTRL_EPID_MASK  (0x1Fu << 16)
#define XHCI_TRB_CTRL_SLOT_SHIFT 24u
#define XHCI_TRB_CTRL_SLOT_MASK  (0xFFu << 24)

/* Setup Stage TRT values */
#define XHCI_TRT_NO_DATA      0u
#define XHCI_TRT_OUT_DATA     2u
#define XHCI_TRT_IN_DATA      3u

/* TRB types */
#define XHCI_TRB_NORMAL            1u
#define XHCI_TRB_SETUP_STAGE       2u
#define XHCI_TRB_DATA_STAGE        3u
#define XHCI_TRB_STATUS_STAGE      4u
#define XHCI_TRB_ISOCH             5u
#define XHCI_TRB_LINK              6u
#define XHCI_TRB_EVENT_DATA        7u
#define XHCI_TRB_NOOP              8u
#define XHCI_TRB_ENABLE_SLOT       9u
#define XHCI_TRB_DISABLE_SLOT      10u
#define XHCI_TRB_ADDRESS_DEVICE    11u
#define XHCI_TRB_CONFIGURE_EP      12u
#define XHCI_TRB_EVALUATE_CTX      13u
#define XHCI_TRB_RESET_EP          14u
#define XHCI_TRB_STOP_EP           15u
#define XHCI_TRB_SET_TR_DEQUEUE    16u
#define XHCI_TRB_RESET_DEVICE      17u
#define XHCI_TRB_NOOP_CMD          23u
#define XHCI_TRB_TRANSFER_EVENT    32u
#define XHCI_TRB_CMD_COMPLETION    33u
#define XHCI_TRB_PORT_STATUS_CHG   34u
#define XHCI_TRB_HOST_CTRL_EVENT   37u
#define XHCI_TRB_MFINDEX_WRAP      39u

/* Completion codes */
#define XHCI_CC_INVALID            0u
#define XHCI_CC_SUCCESS            1u
#define XHCI_CC_DATA_BUFFER_ERR    2u
#define XHCI_CC_BABBLE_DETECTED    3u
#define XHCI_CC_USB_TX_ERR         4u
#define XHCI_CC_TRB_ERR            5u
#define XHCI_CC_STALL_ERR          6u
#define XHCI_CC_SHORT_PACKET       13u
#define XHCI_CC_RING_UNDERRUN      14u
#define XHCI_CC_RING_OVERRUN       15u
#define XHCI_CC_STOPPED            26u
#define XHCI_CC_STOPPED_LEN_INV    27u

/* Slot states */
#define XHCI_SLOT_STATE_DISABLED   0u
#define XHCI_SLOT_STATE_DEFAULT    1u
#define XHCI_SLOT_STATE_ADDRESSED  2u
#define XHCI_SLOT_STATE_CONFIGURED 3u

/* Endpoint states */
#define XHCI_EP_STATE_DISABLED     0u
#define XHCI_EP_STATE_RUNNING      1u
#define XHCI_EP_STATE_HALTED       2u
#define XHCI_EP_STATE_STOPPED      3u
#define XHCI_EP_STATE_ERROR        4u

/* Endpoint types */
#define XHCI_EP_TYPE_ISOCH_OUT     1u
#define XHCI_EP_TYPE_BULK_OUT      2u
#define XHCI_EP_TYPE_INTR_OUT      3u
#define XHCI_EP_TYPE_CONTROL       4u
#define XHCI_EP_TYPE_ISOCH_IN      5u
#define XHCI_EP_TYPE_BULK_IN       6u
#define XHCI_EP_TYPE_INTR_IN       7u

/* ---- Transfer ring static state ---- */

#define XHCI_MAX_RING_TRBS         64u
#define XHCI_RING_BUF_BYTES        (XHCI_MAX_RING_TRBS * XHCI_TRB_SIZE)
#define XHCI_SCRATCH_BYTES         1024u

static uint8_t  g_scratch[XHCI_SCRATCH_BYTES];
static uint8_t  g_ring_buf[XHCI_RING_BUF_BYTES];
static uint32_t g_ring_base_lo;
static uint32_t g_ring_base_hi;
static uint32_t g_ring_capacity;
static uint32_t g_ring_enqueue_idx;
static uint32_t g_ring_pcs;
static uint32_t g_ring_wrap_count;
static uint32_t g_ring_total_enqueued;

/* Static register block for quick self-contained inspection/simulation */
#define XHCI_MAX_PORTS 16u
static uint8_t  g_cap_regs[XHCI_CAP_SIZE];
static uint32_t g_usbcmd;
static uint32_t g_usbsts;
static uint32_t g_pagesize;
static uint32_t g_dnctrl;
static uint32_t g_crcr_lo;
static uint32_t g_crcr_hi;
static uint32_t g_dcbaap_lo;
static uint32_t g_dcbaap_hi;
static uint32_t g_config;
static uint32_t g_portsc[XHCI_MAX_PORTS];

/* ---- Internal little-endian helpers (no libc calls) ---- */

INTERNAL void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL uint32_t trb_make_ctrl(uint32_t type, uint32_t flags, uint32_t cycle) {
    return ((type & 0x3Fu) << XHCI_TRB_CTRL_TYPE_SHIFT)
         | (flags & ~(XHCI_TRB_CTRL_TYPE_MASK | XHCI_TRB_CTRL_CYCLE))
         | (cycle & 1u);
}

INTERNAL uint32_t trb_make_status_tx(uint32_t tx_len, uint32_t td_size, uint32_t intr_target) {
    return (tx_len & 0x1FFFFu)
         | ((td_size & 0x1Fu) << 17)
         | ((intr_target & 0x3FFu) << 22);
}

/* ---- Module & scratch memory exports ---- */

WASM_EXPORT uint32_t xhci_module_version(void) {
    return XHCI_MODULE_VERSION;
}

WASM_EXPORT uint32_t xhci_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t xhci_get_scratch_size(void) {
    return XHCI_SCRATCH_BYTES;
}

WASM_EXPORT uint32_t xhci_get_ring_ptr(void) {
    return (uint32_t)(uintptr_t)&g_ring_buf[0];
}

WASM_EXPORT uint32_t xhci_get_cap_regs_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cap_regs[0];
}

/* ---- Capability register encode/decode ---- */

WASM_EXPORT uint32_t xhci_pack_hcsparams1(uint8_t max_slots, uint32_t max_intrs, uint8_t max_ports) {
    return (uint32_t)max_slots
         | ((max_intrs & 0x7FFu) << 8)
         | ((uint32_t)max_ports << 24);
}

WASM_EXPORT uint32_t xhci_hcsparams1_max_slots(uint32_t hcsparams1) {
    return hcsparams1 & 0xFFu;
}

WASM_EXPORT uint32_t xhci_hcsparams1_max_intrs(uint32_t hcsparams1) {
    return (hcsparams1 >> 8) & 0x7FFu;
}

WASM_EXPORT uint32_t xhci_hcsparams1_max_ports(uint32_t hcsparams1) {
    return (hcsparams1 >> 24) & 0xFFu;
}

WASM_EXPORT uint32_t xhci_pack_hcsparams2(uint8_t ist, uint8_t erst_max, uint8_t spr, uint32_t max_scratchpad_bufs) {
    uint32_t lo = max_scratchpad_bufs & 0x1Fu;
    uint32_t hi = (max_scratchpad_bufs >> 5) & 0x1Fu;
    return ((uint32_t)ist & 0xFu)
         | (((uint32_t)erst_max & 0xFu) << 4)
         | (hi << 21)
         | (((uint32_t)spr & 1u) << 26)
         | (lo << 27);
}

WASM_EXPORT uint32_t xhci_hcsparams2_ist(uint32_t hcsparams2) {
    return hcsparams2 & 0xFu;
}

WASM_EXPORT uint32_t xhci_hcsparams2_erst_max(uint32_t hcsparams2) {
    return (hcsparams2 >> 4) & 0xFu;
}

WASM_EXPORT uint32_t xhci_hcsparams2_spr(uint32_t hcsparams2) {
    return (hcsparams2 >> 26) & 1u;
}

WASM_EXPORT uint32_t xhci_hcsparams2_max_scratchpad_bufs(uint32_t hcsparams2) {
    uint32_t hi = (hcsparams2 >> 21) & 0x1Fu;
    uint32_t lo = (hcsparams2 >> 27) & 0x1Fu;
    return (hi << 5) | lo;
}

WASM_EXPORT uint32_t xhci_pack_hccparams1(
    uint8_t ac64,
    uint8_t csz,
    uint8_t ppc,
    uint8_t max_psa_size,
    uint32_t xecp,
    uint32_t extra_flags
) {
    uint32_t v = extra_flags & 0x0FFCu;
    v &= ~(XHCI_HCC1_AC64 | XHCI_HCC1_CSZ | XHCI_HCC1_PPC);
    if (ac64 & 1u) v |= XHCI_HCC1_AC64;
    if (csz & 1u)  v |= XHCI_HCC1_CSZ;
    if (ppc & 1u)  v |= XHCI_HCC1_PPC;
    v |= ((uint32_t)max_psa_size & 0xFu) << 12;
    v |= (xecp & 0xFFFFu) << 16;
    return v;
}

WASM_EXPORT uint32_t xhci_hccparams1_ac64(uint32_t hccparams1) {
    return hccparams1 & 1u;
}

WASM_EXPORT uint32_t xhci_hccparams1_csz(uint32_t hccparams1) {
    return (hccparams1 >> 2) & 1u;
}

WASM_EXPORT uint32_t xhci_hccparams1_ppc(uint32_t hccparams1) {
    return (hccparams1 >> 3) & 1u;
}

WASM_EXPORT uint32_t xhci_hccparams1_xecp(uint32_t hccparams1) {
    return (hccparams1 >> 16) & 0xFFFFu;
}

WASM_EXPORT uint32_t xhci_cap_encode(
    uint8_t *out,
    uint8_t caplength,
    uint32_t hciversion,
    uint32_t hcsparams1,
    uint32_t hcsparams2,
    uint32_t hcsparams3,
    uint32_t hccparams1,
    uint32_t dboff,
    uint32_t rtsoff,
    uint32_t hccparams2
) {
    if (!out) return 0u;
    zero_bytes(out, XHCI_CAP_SIZE);
    out[0] = caplength;
    out[1] = 0u;
    write_u16_le(out + XHCI_CAP_HCIVERSION, (uint16_t)(hciversion & 0xFFFFu));
    write_u32_le(out + XHCI_CAP_HCSPARAMS1, hcsparams1);
    write_u32_le(out + XHCI_CAP_HCSPARAMS2, hcsparams2);
    write_u32_le(out + XHCI_CAP_HCSPARAMS3, hcsparams3);
    write_u32_le(out + XHCI_CAP_HCCPARAMS1, hccparams1);
    write_u32_le(out + XHCI_CAP_DBOFF, dboff & ~0x3u);
    write_u32_le(out + XHCI_CAP_RTSOFF, rtsoff & ~0x1Fu);
    write_u32_le(out + XHCI_CAP_HCCPARAMS2, hccparams2);
    return XHCI_CAP_SIZE;
}

WASM_EXPORT uint32_t xhci_cap_read_field(const uint8_t *cap, uint32_t offset) {
    if (!cap) return 0u;
    if (offset == XHCI_CAP_CAPLENGTH) return (uint32_t)cap[0];
    if (offset == XHCI_CAP_HCIVERSION) return (uint32_t)read_u16_le(cap + XHCI_CAP_HCIVERSION);
    if (offset >= XHCI_CAP_SIZE || (offset & 3u) != 0u) return 0u;
    return read_u32_le(cap + offset);
}

WASM_EXPORT void xhci_ctrl_init(
    uint8_t max_slots,
    uint32_t max_intrs,
    uint8_t max_ports,
    uint32_t hciversion,
    uint8_t csz64
) {
    uint32_t ports = (max_ports > XHCI_MAX_PORTS) ? XHCI_MAX_PORTS : max_ports;
    uint32_t hcs1 = xhci_pack_hcsparams1(max_slots, max_intrs, (uint8_t)ports);
    uint32_t hcs2 = xhci_pack_hcsparams2(0u, 15u, 0u, 0u);
    uint32_t hcc1 = xhci_pack_hccparams1(1u, csz64 & 1u, 1u, 4u, 0x0200u, 0u);
    uint32_t i;

    xhci_cap_encode(
        g_cap_regs,
        0x20u,
        hciversion,
        hcs1,
        hcs2,
        0u,
        hcc1,
        0x0800u,
        0x1000u,
        0u
    );

    g_usbcmd = 0u;
    g_usbsts = XHCI_USBSTS_HCH;
    g_pagesize = 1u; /* 4 KiB page size */
    g_dnctrl = 0u;
    g_crcr_lo = 0u;
    g_crcr_hi = 0u;
    g_dcbaap_lo = 0u;
    g_dcbaap_hi = 0u;
    g_config = 0u;
    for (i = 0; i < XHCI_MAX_PORTS; i++) {
        g_portsc[i] = (i < ports) ? XHCI_PORTSC_PP : 0u;
    }
}

/* ---- Operational & PORTSC register helpers ---- */

WASM_EXPORT uint32_t xhci_pack_usbcmd(uint8_t rs, uint8_t hcrst, uint8_t inte, uint8_t hsee) {
    uint32_t v = 0u;
    if (rs & 1u)    v |= XHCI_USBCMD_RS;
    if (hcrst & 1u) v |= XHCI_USBCMD_HCRST;
    if (inte & 1u)  v |= XHCI_USBCMD_INTE;
    if (hsee & 1u)  v |= XHCI_USBCMD_HSEE;
    return v;
}

WASM_EXPORT uint32_t xhci_usbcmd_get_bit(uint32_t usbcmd, uint8_t bit) {
    if (bit > 31u) return 0u;
    return (usbcmd >> bit) & 1u;
}

WASM_EXPORT uint32_t xhci_pack_usbsts(uint8_t hch, uint8_t hse, uint8_t eint, uint8_t pcd, uint8_t cnr) {
    uint32_t v = 0u;
    if (hch & 1u)  v |= XHCI_USBSTS_HCH;
    if (hse & 1u)  v |= XHCI_USBSTS_HSE;
    if (eint & 1u) v |= XHCI_USBSTS_EINT;
    if (pcd & 1u)  v |= XHCI_USBSTS_PCD;
    if (cnr & 1u)  v |= XHCI_USBSTS_CNR;
    return v;
}

WASM_EXPORT uint32_t xhci_usbsts_write_rw1c(uint32_t current, uint32_t write_val) {
    return current & ~(write_val & XHCI_USBSTS_RW1C_MASK);
}

WASM_EXPORT uint32_t xhci_pack_portsc(
    uint8_t ccs,
    uint8_t ped,
    uint8_t pr,
    uint8_t pls,
    uint8_t speed,
    uint8_t pp,
    uint8_t wrc,
    uint8_t csc,
    uint8_t prc
) {
    uint32_t v = 0u;
    if (ccs & 1u) v |= XHCI_PORTSC_CCS;
    if (ped & 1u) v |= XHCI_PORTSC_PED;
    if (pr & 1u)  v |= XHCI_PORTSC_PR;
    v |= ((uint32_t)pls & 0xFu) << XHCI_PORTSC_PLS_SHIFT;
    v |= ((uint32_t)speed & 0xFu) << XHCI_PORTSC_SPEED_SHIFT;
    if (pp & 1u)  v |= XHCI_PORTSC_PP;
    if (wrc & 1u) v |= XHCI_PORTSC_WRC;
    if (csc & 1u) v |= XHCI_PORTSC_CSC;
    if (prc & 1u) v |= XHCI_PORTSC_PRC;
    return v;
}

WASM_EXPORT uint32_t xhci_portsc_ccs(uint32_t portsc) { return (portsc & XHCI_PORTSC_CCS) ? 1u : 0u; }
WASM_EXPORT uint32_t xhci_portsc_ped(uint32_t portsc) { return (portsc & XHCI_PORTSC_PED) ? 1u : 0u; }
WASM_EXPORT uint32_t xhci_portsc_pr(uint32_t portsc)  { return (portsc & XHCI_PORTSC_PR)  ? 1u : 0u; }
WASM_EXPORT uint32_t xhci_portsc_pls(uint32_t portsc) { return (portsc >> XHCI_PORTSC_PLS_SHIFT) & 0xFu; }
WASM_EXPORT uint32_t xhci_portsc_speed(uint32_t portsc) { return (portsc >> XHCI_PORTSC_SPEED_SHIFT) & 0xFu; }
WASM_EXPORT uint32_t xhci_portsc_pp(uint32_t portsc)  { return (portsc & XHCI_PORTSC_PP)  ? 1u : 0u; }
WASM_EXPORT uint32_t xhci_portsc_wrc(uint32_t portsc) { return (portsc & XHCI_PORTSC_WRC) ? 1u : 0u; }
WASM_EXPORT uint32_t xhci_portsc_csc(uint32_t portsc) { return (portsc & XHCI_PORTSC_CSC) ? 1u : 0u; }
WASM_EXPORT uint32_t xhci_portsc_prc(uint32_t portsc) { return (portsc & XHCI_PORTSC_PRC) ? 1u : 0u; }

/*
 * Apply xHCI PORTSC write semantics:
 *   - Read-only bits (CCS, OCA, Speed, CAS, DR) are preserved.
 *   - RW1C bits (PED, CSC, PEC, WRC, OCC, PRC, PLC, CEC) clear on write 1.
 *   - RW bits (PP, PIC, WCE, WDE, WOE) update to written value.
 *   - PLS updates only when LWS (bit 16) is set.
 *   - PR (bit 4) sets on write 1.
 */
WASM_EXPORT uint32_t xhci_portsc_write_rw1c(uint32_t current, uint32_t write_val) {
    uint32_t next = current & XHCI_PORTSC_RO_MASK;
    uint32_t rw1c_kept = (current & XHCI_PORTSC_RW1C_MASK) & ~(write_val & XHCI_PORTSC_RW1C_MASK);
    uint32_t rw_bits = write_val & XHCI_PORTSC_RW_MASK;
    uint32_t pls_bits = (write_val & XHCI_PORTSC_LWS)
                      ? (write_val & XHCI_PORTSC_PLS_MASK)
                      : (current & XHCI_PORTSC_PLS_MASK);
    uint32_t pr_bit = (current | write_val) & XHCI_PORTSC_PR;
    return next | rw1c_kept | rw_bits | pls_bits | pr_bit;
}

WASM_EXPORT void xhci_op_write32(uint32_t offset, uint32_t val) {
    if (offset == XHCI_OP_USBCMD) {
        if (val & XHCI_USBCMD_HCRST) {
            g_usbcmd = val & ~(XHCI_USBCMD_RS | XHCI_USBCMD_HCRST);
            g_usbsts = XHCI_USBSTS_HCH;
            g_dnctrl = 0u;
            g_crcr_lo = 0u;
            g_crcr_hi = 0u;
            g_dcbaap_lo = 0u;
            g_dcbaap_hi = 0u;
            g_config = 0u;
        } else {
            g_usbcmd = val;
            if (val & XHCI_USBCMD_RS) {
                g_usbsts &= ~XHCI_USBSTS_HCH;
            } else {
                g_usbsts |= XHCI_USBSTS_HCH;
            }
        }
        return;
    }
    if (offset == XHCI_OP_USBSTS) {
        g_usbsts = xhci_usbsts_write_rw1c(g_usbsts, val);
        return;
    }
    if (offset == XHCI_OP_DNCTRL) { g_dnctrl = val & 0xFFFFu; return; }
    if (offset == XHCI_OP_CRCR_LO) { g_crcr_lo = val; return; }
    if (offset == XHCI_OP_CRCR_HI) { g_crcr_hi = val; return; }
    if (offset == XHCI_OP_DCBAAP_LO) { g_dcbaap_lo = val & ~0x3Fu; return; }
    if (offset == XHCI_OP_DCBAAP_HI) { g_dcbaap_hi = val; return; }
    if (offset == XHCI_OP_CONFIG) { g_config = val & 0xFFu; return; }
    if (offset >= XHCI_OP_PORTSC_BASE) {
        uint32_t rel = offset - XHCI_OP_PORTSC_BASE;
        if ((rel % XHCI_OP_PORT_STRIDE) == 0u) {
            uint32_t idx = rel / XHCI_OP_PORT_STRIDE;
            if (idx < XHCI_MAX_PORTS) {
                g_portsc[idx] = xhci_portsc_write_rw1c(g_portsc[idx], val);
            }
        }
    }
}

WASM_EXPORT uint32_t xhci_op_read32(uint32_t offset) {
    if (offset == XHCI_OP_USBCMD) return g_usbcmd;
    if (offset == XHCI_OP_USBSTS) return g_usbsts;
    if (offset == XHCI_OP_PAGESIZE) return g_pagesize;
    if (offset == XHCI_OP_DNCTRL) return g_dnctrl;
    if (offset == XHCI_OP_CRCR_LO) return g_crcr_lo;
    if (offset == XHCI_OP_CRCR_HI) return g_crcr_hi;
    if (offset == XHCI_OP_DCBAAP_LO) return g_dcbaap_lo;
    if (offset == XHCI_OP_DCBAAP_HI) return g_dcbaap_hi;
    if (offset == XHCI_OP_CONFIG) return g_config;
    if (offset >= XHCI_OP_PORTSC_BASE) {
        uint32_t rel = offset - XHCI_OP_PORTSC_BASE;
        if ((rel % XHCI_OP_PORT_STRIDE) == 0u) {
            uint32_t idx = rel / XHCI_OP_PORT_STRIDE;
            if (idx < XHCI_MAX_PORTS) return g_portsc[idx];
        }
    }
    return 0u;
}

WASM_EXPORT void xhci_port_set_raw(uint8_t port_num, uint32_t val) {
    if (port_num == 0u || port_num > XHCI_MAX_PORTS) return;
    g_portsc[port_num - 1u] = val;
}

/* ---- Generic 16-byte TRB encode/decode ---- */

WASM_EXPORT void xhci_trb_encode(
    uint8_t *out,
    uint32_t param_lo,
    uint32_t param_hi,
    uint32_t status,
    uint32_t control
) {
    if (!out) return;
    write_u32_le(out + 0u, param_lo);
    write_u32_le(out + 4u, param_hi);
    write_u32_le(out + 8u, status);
    write_u32_le(out + 12u, control);
}

WASM_EXPORT uint32_t xhci_trb_param_lo(const uint8_t *trb) {
    return trb ? read_u32_le(trb + 0u) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_param_hi(const uint8_t *trb) {
    return trb ? read_u32_le(trb + 4u) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_status(const uint8_t *trb) {
    return trb ? read_u32_le(trb + 8u) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_control(const uint8_t *trb) {
    return trb ? read_u32_le(trb + 12u) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_type(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 12u) >> XHCI_TRB_CTRL_TYPE_SHIFT) & 0x3Fu) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_cycle(const uint8_t *trb) {
    return trb ? (read_u32_le(trb + 12u) & 1u) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_flag(const uint8_t *trb, uint8_t bit) {
    if (!trb || bit > 31u) return 0u;
    return (read_u32_le(trb + 12u) >> bit) & 1u;
}

/* ---- Specific TRB builders/parsers ---- */

WASM_EXPORT void xhci_trb_build_normal(
    uint8_t *out,
    uint32_t buf_lo,
    uint32_t buf_hi,
    uint32_t tx_len,
    uint8_t td_size,
    uint32_t intr_target,
    uint32_t flags,
    uint8_t cycle
) {
    uint32_t status = trb_make_status_tx(tx_len, td_size, intr_target);
    uint32_t allowed = XHCI_TRB_CTRL_ENT | XHCI_TRB_CTRL_ISP | XHCI_TRB_CTRL_NS
                     | XHCI_TRB_CTRL_CH | XHCI_TRB_CTRL_IOC | XHCI_TRB_CTRL_IDT;
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_NORMAL, flags & allowed, cycle);
    xhci_trb_encode(out, buf_lo, buf_hi, status, ctrl);
}

WASM_EXPORT uint32_t xhci_trb_tx_len(const uint8_t *trb) {
    return trb ? (read_u32_le(trb + 8u) & 0x1FFFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_td_size(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 8u) >> 17) & 0x1Fu) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_intr_target(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 8u) >> 22) & 0x3FFu) : 0u;
}

/*
 * Setup Stage TRB: copies 8-byte setup packet into param[0..7], sets len=8,
 * IDT=1, TRT[17:16], optional IOC, and Cycle bit.
 */
WASM_EXPORT void xhci_trb_build_setup(
    uint8_t *out,
    const uint8_t *setup8,
    uint8_t trt,
    uint32_t intr_target,
    uint8_t ioc,
    uint8_t cycle
) {
    uint32_t status;
    uint32_t flags;
    uint32_t ctrl;
    if (!out || !setup8) return;
    copy_bytes(out, setup8, 8u);
    status = trb_make_status_tx(8u, 0u, intr_target);
    flags = XHCI_TRB_CTRL_IDT
          | (((uint32_t)trt & 0x3u) << XHCI_TRB_CTRL_TRT_SHIFT)
          | ((ioc & 1u) ? XHCI_TRB_CTRL_IOC : 0u);
    ctrl = trb_make_ctrl(XHCI_TRB_SETUP_STAGE, flags, cycle);
    write_u32_le(out + 8u, status);
    write_u32_le(out + 12u, ctrl);
}

WASM_EXPORT uint32_t xhci_trb_setup_trt(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 12u) >> XHCI_TRB_CTRL_TRT_SHIFT) & 0x3u) : 0u;
}

WASM_EXPORT void xhci_trb_setup_get_packet(const uint8_t *trb, uint8_t *out8) {
    if (!trb || !out8) return;
    copy_bytes(out8, trb, 8u);
}

/* Data Stage TRB: DIR=1 is IN (device to host), DIR=0 is OUT. */
WASM_EXPORT void xhci_trb_build_data(
    uint8_t *out,
    uint32_t buf_lo,
    uint32_t buf_hi,
    uint32_t tx_len,
    uint8_t td_size,
    uint32_t intr_target,
    uint8_t dir_in,
    uint32_t flags,
    uint8_t cycle
) {
    uint32_t status = trb_make_status_tx(tx_len, td_size, intr_target);
    uint32_t allowed = XHCI_TRB_CTRL_ENT | XHCI_TRB_CTRL_ISP | XHCI_TRB_CTRL_NS
                     | XHCI_TRB_CTRL_CH | XHCI_TRB_CTRL_IOC | XHCI_TRB_CTRL_IDT;
    uint32_t f = (flags & allowed) | ((dir_in & 1u) ? XHCI_TRB_CTRL_DIR : 0u);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_DATA_STAGE, f, cycle);
    xhci_trb_encode(out, buf_lo, buf_hi, status, ctrl);
}

WASM_EXPORT uint32_t xhci_trb_dir(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 12u) & XHCI_TRB_CTRL_DIR) ? 1u : 0u) : 0u;
}

/* Status Stage TRB */
WASM_EXPORT void xhci_trb_build_status(
    uint8_t *out,
    uint32_t intr_target,
    uint8_t dir_in,
    uint8_t ch,
    uint8_t ioc,
    uint8_t cycle
) {
    uint32_t status = trb_make_status_tx(0u, 0u, intr_target);
    uint32_t f = ((dir_in & 1u) ? XHCI_TRB_CTRL_DIR : 0u)
               | ((ch & 1u) ? XHCI_TRB_CTRL_CH : 0u)
               | ((ioc & 1u) ? XHCI_TRB_CTRL_IOC : 0u);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_STATUS_STAGE, f, cycle);
    xhci_trb_encode(out, 0u, 0u, status, ctrl);
}

/* Link TRB: ring segment pointer must be 16-byte aligned. */
WASM_EXPORT void xhci_trb_build_link(
    uint8_t *out,
    uint32_t seg_ptr_lo,
    uint32_t seg_ptr_hi,
    uint32_t intr_target,
    uint8_t tc,
    uint8_t ch,
    uint8_t ioc,
    uint8_t cycle
) {
    uint32_t status = (intr_target & 0x3FFu) << 22;
    uint32_t f = ((tc & 1u) ? XHCI_TRB_CTRL_TC : 0u)
               | ((ch & 1u) ? XHCI_TRB_CTRL_CH : 0u)
               | ((ioc & 1u) ? XHCI_TRB_CTRL_IOC : 0u);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_LINK, f, cycle);
    xhci_trb_encode(out, seg_ptr_lo & ~0xFu, seg_ptr_hi, status, ctrl);
}

/* Enable Slot Command TRB */
WASM_EXPORT void xhci_trb_build_enable_slot(uint8_t *out, uint8_t slot_type, uint8_t cycle) {
    uint32_t ctrl = trb_make_ctrl(
        XHCI_TRB_ENABLE_SLOT,
        ((uint32_t)slot_type & 0x1Fu) << 16,
        cycle
    );
    xhci_trb_encode(out, 0u, 0u, 0u, ctrl);
}

/* Address Device Command TRB */
WASM_EXPORT void xhci_trb_build_address_device(
    uint8_t *out,
    uint32_t input_ctx_lo,
    uint32_t input_ctx_hi,
    uint8_t slot_id,
    uint8_t bsr,
    uint8_t cycle
) {
    uint32_t f = ((bsr & 1u) ? XHCI_TRB_CTRL_BSR : 0u)
               | ((uint32_t)slot_id << XHCI_TRB_CTRL_SLOT_SHIFT);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_ADDRESS_DEVICE, f, cycle);
    xhci_trb_encode(out, input_ctx_lo & ~0xFu, input_ctx_hi, 0u, ctrl);
}

/* Configure Endpoint Command TRB */
WASM_EXPORT void xhci_trb_build_configure_ep(
    uint8_t *out,
    uint32_t input_ctx_lo,
    uint32_t input_ctx_hi,
    uint8_t slot_id,
    uint8_t dc,
    uint8_t cycle
) {
    uint32_t f = ((dc & 1u) ? XHCI_TRB_CTRL_DC : 0u)
               | ((uint32_t)slot_id << XHCI_TRB_CTRL_SLOT_SHIFT);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_CONFIGURE_EP, f, cycle);
    xhci_trb_encode(out, input_ctx_lo & ~0xFu, input_ctx_hi, 0u, ctrl);
}

/* Transfer Event TRB */
WASM_EXPORT void xhci_trb_build_transfer_event(
    uint8_t *out,
    uint32_t trb_ptr_lo,
    uint32_t trb_ptr_hi,
    uint32_t tx_len,
    uint8_t cc,
    uint8_t ed,
    uint8_t ep_id,
    uint8_t slot_id,
    uint8_t cycle
) {
    uint32_t status = (tx_len & 0xFFFFFFu) | ((uint32_t)cc << 24);
    uint32_t f = ((ed & 1u) ? XHCI_TRB_CTRL_ED : 0u)
               | (((uint32_t)ep_id & 0x1Fu) << XHCI_TRB_CTRL_EPID_SHIFT)
               | ((uint32_t)slot_id << XHCI_TRB_CTRL_SLOT_SHIFT);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_TRANSFER_EVENT, f, cycle);
    xhci_trb_encode(out, trb_ptr_lo, trb_ptr_hi, status, ctrl);
}

/* Command Completion Event TRB */
WASM_EXPORT void xhci_trb_build_cmd_completion(
    uint8_t *out,
    uint32_t cmd_trb_lo,
    uint32_t cmd_trb_hi,
    uint32_t cmd_param,
    uint8_t cc,
    uint8_t vf_id,
    uint8_t slot_id,
    uint8_t cycle
) {
    uint32_t status = (cmd_param & 0xFFFFFFu) | ((uint32_t)cc << 24);
    uint32_t f = ((uint32_t)vf_id << 16)
               | ((uint32_t)slot_id << XHCI_TRB_CTRL_SLOT_SHIFT);
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_CMD_COMPLETION, f, cycle);
    xhci_trb_encode(out, cmd_trb_lo & ~0xFu, cmd_trb_hi, status, ctrl);
}

/* Event / Command common field parsers */
WASM_EXPORT uint32_t xhci_trb_slot_id(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 12u) >> XHCI_TRB_CTRL_SLOT_SHIFT) & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_ep_id(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 12u) >> XHCI_TRB_CTRL_EPID_SHIFT) & 0x1Fu) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_completion_code(const uint8_t *trb) {
    return trb ? ((read_u32_le(trb + 8u) >> 24) & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_trb_event_tx_len(const uint8_t *trb) {
    return trb ? (read_u32_le(trb + 8u) & 0xFFFFFFu) : 0u;
}

/* ---- Slot Context (32-byte) encode/decode ---- */

WASM_EXPORT void xhci_slot_ctx_encode(
    uint8_t *out,
    uint32_t route_string,
    uint8_t speed,
    uint8_t mtt,
    uint8_t hub,
    uint8_t ctx_entries,
    uint32_t max_exit_latency,
    uint8_t root_hub_port_num,
    uint8_t num_ports,
    uint8_t parent_hub_slot_id,
    uint8_t parent_port_num,
    uint8_t ttt,
    uint32_t intr_target,
    uint8_t usb_dev_addr,
    uint8_t slot_state
) {
    uint32_t dw0;
    uint32_t dw1;
    uint32_t dw2;
    uint32_t dw3;
    if (!out) return;
    zero_bytes(out, XHCI_CTX_SIZE);

    dw0 = (route_string & 0xFFFFFu)
        | (((uint32_t)speed & 0xFu) << 20)
        | (((uint32_t)mtt & 1u) << 25)
        | (((uint32_t)hub & 1u) << 26)
        | (((uint32_t)ctx_entries & 0x1Fu) << 27);

    dw1 = (max_exit_latency & 0xFFFFu)
        | ((uint32_t)root_hub_port_num << 16)
        | ((uint32_t)num_ports << 24);

    dw2 = (uint32_t)parent_hub_slot_id
        | ((uint32_t)parent_port_num << 8)
        | (((uint32_t)ttt & 0x3u) << 16)
        | ((intr_target & 0x3FFu) << 22);

    dw3 = (uint32_t)usb_dev_addr
        | (((uint32_t)slot_state & 0x1Fu) << 27);

    write_u32_le(out + 0u, dw0);
    write_u32_le(out + 4u, dw1);
    write_u32_le(out + 8u, dw2);
    write_u32_le(out + 12u, dw3);
}

WASM_EXPORT uint32_t xhci_slot_ctx_route_string(const uint8_t *ctx) {
    return ctx ? (read_u32_le(ctx + 0u) & 0xFFFFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_slot_ctx_speed(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 0u) >> 20) & 0xFu) : 0u;
}

WASM_EXPORT uint32_t xhci_slot_ctx_entries(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 0u) >> 27) & 0x1Fu) : 0u;
}

WASM_EXPORT uint32_t xhci_slot_ctx_root_hub_port_num(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 4u) >> 16) & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_slot_ctx_intr_target(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 8u) >> 22) & 0x3FFu) : 0u;
}

WASM_EXPORT uint32_t xhci_slot_ctx_usb_dev_addr(const uint8_t *ctx) {
    return ctx ? (read_u32_le(ctx + 12u) & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_slot_ctx_slot_state(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 12u) >> 27) & 0x1Fu) : 0u;
}

/* ---- Endpoint Context (32-byte) encode/decode ---- */

WASM_EXPORT void xhci_ep_ctx_encode(
    uint8_t *out,
    uint8_t ep_state,
    uint8_t mult,
    uint8_t max_pstreams,
    uint8_t lsa,
    uint8_t interval,
    uint8_t cerr,
    uint8_t ep_type,
    uint8_t hid,
    uint8_t max_burst_size,
    uint32_t max_packet_size,
    uint32_t tr_dequeue_lo,
    uint32_t tr_dequeue_hi,
    uint8_t dcs,
    uint32_t avg_trb_len,
    uint32_t max_esit_payload
) {
    uint32_t dw0;
    uint32_t dw1;
    uint32_t dw2;
    uint32_t dw4;
    if (!out) return;
    zero_bytes(out, XHCI_CTX_SIZE);

    dw0 = ((uint32_t)ep_state & 0x7u)
        | (((uint32_t)mult & 0x3u) << 8)
        | (((uint32_t)max_pstreams & 0x1Fu) << 10)
        | (((uint32_t)lsa & 1u) << 15)
        | ((uint32_t)interval << 16)
        | (((max_esit_payload >> 16) & 0xFFu) << 24);

    dw1 = (((uint32_t)cerr & 0x3u) << 1)
        | (((uint32_t)ep_type & 0x7u) << 3)
        | (((uint32_t)hid & 1u) << 7)
        | ((uint32_t)max_burst_size << 8)
        | ((max_packet_size & 0xFFFFu) << 16);

    dw2 = (tr_dequeue_lo & ~0xFu) | (dcs & 1u);

    dw4 = (avg_trb_len & 0xFFFFu) | ((max_esit_payload & 0xFFFFu) << 16);

    write_u32_le(out + 0u, dw0);
    write_u32_le(out + 4u, dw1);
    write_u32_le(out + 8u, dw2);
    write_u32_le(out + 12u, tr_dequeue_hi);
    write_u32_le(out + 16u, dw4);
}

WASM_EXPORT uint32_t xhci_ep_ctx_state(const uint8_t *ctx) {
    return ctx ? (read_u32_le(ctx + 0u) & 0x7u) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_mult(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 0u) >> 8) & 0x3u) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_max_pstreams(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 0u) >> 10) & 0x1Fu) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_interval(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 0u) >> 16) & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_type(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 4u) >> 3) & 0x7u) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_max_burst_size(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 4u) >> 8) & 0xFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_max_packet_size(const uint8_t *ctx) {
    return ctx ? ((read_u32_le(ctx + 4u) >> 16) & 0xFFFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_dcs(const uint8_t *ctx) {
    return ctx ? (read_u32_le(ctx + 8u) & 1u) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_tr_dequeue_lo(const uint8_t *ctx) {
    return ctx ? (read_u32_le(ctx + 8u) & ~0xFu) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_tr_dequeue_hi(const uint8_t *ctx) {
    return ctx ? read_u32_le(ctx + 12u) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_avg_trb_len(const uint8_t *ctx) {
    return ctx ? (read_u32_le(ctx + 16u) & 0xFFFFu) : 0u;
}

WASM_EXPORT uint32_t xhci_ep_ctx_max_esit_payload(const uint8_t *ctx) {
    if (!ctx) return 0u;
    uint32_t hi = (read_u32_le(ctx + 0u) >> 24) & 0xFFu;
    uint32_t lo = (read_u32_le(ctx + 16u) >> 16) & 0xFFFFu;
    return (hi << 16) | lo;
}

/* ---- Transfer ring producer enqueue + Link TRB wrap/cycle toggle ---- */

WASM_EXPORT uint32_t xhci_ring_init(
    uint32_t base_addr_lo,
    uint32_t base_addr_hi,
    uint32_t capacity,
    uint8_t init_cycle
) {
    uint32_t link_off;
    if (capacity < 2u || capacity > XHCI_MAX_RING_TRBS) {
        return 0u;
    }
    zero_bytes(g_ring_buf, XHCI_RING_BUF_BYTES);
    g_ring_base_lo = base_addr_lo & ~0xFu;
    g_ring_base_hi = base_addr_hi;
    g_ring_capacity = capacity;
    g_ring_enqueue_idx = 0u;
    g_ring_pcs = init_cycle & 1u;
    g_ring_wrap_count = 0u;
    g_ring_total_enqueued = 0u;

    link_off = (capacity - 1u) * XHCI_TRB_SIZE;
    xhci_trb_build_link(
        g_ring_buf + link_off,
        g_ring_base_lo,
        g_ring_base_hi,
        0u,
        1u, /* Toggle Cycle */
        0u,
        0u,
        (uint8_t)g_ring_pcs
    );
    return 1u;
}

/*
 * Enqueue one TRB onto the active transfer ring.
 * Returns:
 *   0          - enqueued normally (no wrap)
 *   1          - enqueued and wrapped around Link TRB (PCS toggled)
 *   0xFFFFFFFF - ring not initialized
 */
WASM_EXPORT uint32_t xhci_ring_enqueue(
    uint32_t param_lo,
    uint32_t param_hi,
    uint32_t status,
    uint32_t control_no_cycle
) {
    uint32_t off;
    uint32_t ctrl;
    if (g_ring_capacity < 2u) return 0xFFFFFFFFu;

    off = g_ring_enqueue_idx * XHCI_TRB_SIZE;
    ctrl = (control_no_cycle & ~XHCI_TRB_CTRL_CYCLE) | (g_ring_pcs & 1u);
    xhci_trb_encode(g_ring_buf + off, param_lo, param_hi, status, ctrl);
    g_ring_enqueue_idx++;
    g_ring_total_enqueued++;

    if (g_ring_enqueue_idx >= (g_ring_capacity - 1u)) {
        uint32_t link_off = (g_ring_capacity - 1u) * XHCI_TRB_SIZE;
        xhci_trb_build_link(
            g_ring_buf + link_off,
            g_ring_base_lo,
            g_ring_base_hi,
            0u,
            1u, /* Toggle Cycle */
            0u,
            0u,
            (uint8_t)g_ring_pcs
        );
        g_ring_pcs ^= 1u;
        g_ring_enqueue_idx = 0u;
        g_ring_wrap_count++;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t xhci_ring_enqueue_normal(
    uint32_t buf_lo,
    uint32_t buf_hi,
    uint32_t tx_len,
    uint8_t td_size,
    uint32_t intr_target,
    uint32_t flags
) {
    uint32_t status = trb_make_status_tx(tx_len, td_size, intr_target);
    uint32_t allowed = XHCI_TRB_CTRL_ENT | XHCI_TRB_CTRL_ISP | XHCI_TRB_CTRL_NS
                     | XHCI_TRB_CTRL_CH | XHCI_TRB_CTRL_IOC | XHCI_TRB_CTRL_IDT;
    uint32_t ctrl = trb_make_ctrl(XHCI_TRB_NORMAL, flags & allowed, 0u);
    return xhci_ring_enqueue(buf_lo, buf_hi, status, ctrl);
}

WASM_EXPORT uint32_t xhci_ring_get_capacity(void)       { return g_ring_capacity; }
WASM_EXPORT uint32_t xhci_ring_get_enqueue_idx(void)    { return g_ring_enqueue_idx; }
WASM_EXPORT uint32_t xhci_ring_get_pcs(void)            { return g_ring_pcs; }
WASM_EXPORT uint32_t xhci_ring_get_wrap_count(void)     { return g_ring_wrap_count; }
WASM_EXPORT uint32_t xhci_ring_get_total_enqueued(void) { return g_ring_total_enqueued; }

WASM_EXPORT uint32_t xhci_ring_read_trb(uint32_t idx, uint8_t *out16) {
    if (!out16 || idx >= g_ring_capacity) return 0u;
    copy_bytes(out16, g_ring_buf + (idx * XHCI_TRB_SIZE), XHCI_TRB_SIZE);
    return 1u;
}
