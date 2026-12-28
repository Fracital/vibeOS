/*
 * parport.c - Windows XP SP1 Parallel Port Driver (parport.sys) core helpers
 *             ported to freestanding C->WASM.
 *
 * Source references (NT 5.1 XPSP1):
 *   drivers/parallel/parport2/parport.h  - DSR/DCR bits, extensibility bytes,
 *                                          FAMILY_*, PAR_ONLINE/PAR_OFF_LINE/
 *                                          PAR_PAPER_EMPTY/PAR_BUSY/PAR_NO_CABLE
 *   public/ddk/inc/parallel.h            - ECR_* mode/FIFO bits, SET_DCR,
 *                                          P1284_PHASE, P1284_HW_MODE
 *   drivers/parallel/parport2/ieee1284.c - IeeeEnter1284Mode,
 *                                          IeeeTerminate1284Mode,
 *                                          afpForward[] / arpReverse[]
 *   drivers/parallel/parport2/utils.c    - P4ReadRawIeee1284DeviceId
 *   drivers/parallel/parport2/chipmode.c - ECR mode & FIFO handling
 *   drivers/parallel/parport2/byte.c     - BYTE_EXTENSIBILITY | DEVICE_ID_REQ
 *   drivers/parallel/parport2/epp.c      - EPP address handshake constants
 *   drivers/parallel/parport2/becp.c     - BECP_EXTENSIBILITY
 */

typedef unsigned char  uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int   uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* =========================================================================
 * NT 5.1 parport.h: Status Register (DSR, base + 1, LPT1 = 0x379)
 * ========================================================================= */
#define PAR_STATUS_NOT_ERROR    0x08u /* active-low: 0 = error/fault */
#define PAR_STATUS_SLCT         0x10u /* active-high: 1 = selected/online */
#define PAR_STATUS_PE           0x20u /* active-high: 1 = paper empty */
#define PAR_STATUS_NOT_ACK      0x40u /* active-low: 0 = ack */
#define PAR_STATUS_NOT_BUSY     0x80u /* active-low: 0 = busy */

/* IEEE 1284 aliases for DSR (parport.h) */
#define DSR_NOT_BUSY            0x80u
#define DSR_PTR_CLK             0x40u /* PeriphClk / nAck */
#define DSR_ACK_DATA_REQ        0x20u /* nAckReverse / PE */
#define DSR_XFLAG               0x10u /* XFlag / Select */
#define DSR_NOT_DATA_AVAIL      0x08u /* nPeriphRequest / nFault */

/* Packed logical flags returned by parport_decode_dsr() */
#define DSR_FLAG_BUSY           0x01u
#define DSR_FLAG_ACK            0x02u
#define DSR_FLAG_PAPER_END      0x04u
#define DSR_FLAG_SELECT_IN      0x08u
#define DSR_FLAG_ERROR          0x10u

/* =========================================================================
 * NT 5.1 parport.h: Control Register (DCR, base + 2, LPT1 = 0x37A)
 * ========================================================================= */
#define DCR_STROBE              0x01u /* PAR_CONTROL_STROBE */
#define DCR_AUTOFEED            0x02u /* PAR_CONTROL_AUTOFD */
#define DCR_NOT_INIT            0x04u /* PAR_CONTROL_NOT_INIT (0 = init) */
#define DCR_SELECT_IN           0x08u /* PAR_CONTROL_SLIN */
#define DCR_ACKINT_ENABLED      0x10u /* PAR_CONTROL_IRQ_ENB */
#define DCR_DIRECTION           0x20u /* PAR_CONTROL_DIR (1 = read/bidir) */
#define DCR_RESERVED            0xC0u /* PAR_CONTROL_WR_CONTROL */
#define DCR_NEUTRAL             (DCR_RESERVED | DCR_SELECT_IN | DCR_NOT_INIT)

/* Packed logical flags returned by parport_decode_dcr() */
#define DCR_FLAG_STROBE         0x01u
#define DCR_FLAG_AUTO_LF        0x02u
#define DCR_FLAG_INIT           0x04u
#define DCR_FLAG_SELECT         0x08u
#define DCR_FLAG_IRQ_EN         0x10u
#define DCR_FLAG_BIDIR          0x20u

/* =========================================================================
 * NT 5.1 public/ddk/inc/parallel.h: Extended Control Register (ECR)
 * ========================================================================= */
#define ECR_MODE_SHIFT          5u
#define ECR_ERRINT_DISABLED     0x10u
#define ECR_DMA_ENABLED         0x08u
#define ECR_SVC_INT_DISABLED    0x04u
#define ECR_FIFO_MASK           0x03u
#define ECR_FIFO_FULL           0x02u
#define ECR_FIFO_EMPTY          0x01u
#define ECR_FIFO_SOME_DATA      0x00u

/* P1284_HW_MODE values (public/ddk/inc/parallel.h) */
#define HW_MODE_COMPATIBILITY   0u /* Standard / SPP (0x00) */
#define HW_MODE_PS2             1u /* Byte / PS/2    (0x20) */
#define HW_MODE_FAST_CENTRONICS 2u /* Fast Centronics / FIFO (0x40) */
#define HW_MODE_ECP             3u /* ECP            (0x60) */
#define HW_MODE_EPP             4u /* EPP            (0x80) */
#define HW_MODE_RESERVED        5u /* Reserved       (0xA0) */
#define HW_MODE_TEST            6u /* Test           (0xC0) */
#define HW_MODE_CONFIGURATION   7u /* Configuration  (0xE0) */

#define DEFAULT_ECR_COMPATIBILITY 0x14u
#define DEFAULT_ECR_PS2           0x34u
#define DEFAULT_ECR_ECP           0x74u
#define DEFAULT_ECR_TEST          0xD4u
#define DEFAULT_ECR_CONFIGURATION 0xF4u

/* =========================================================================
 * NT 5.1 parport.h: IEEE 1284 Extensibility & Protocol Family Constants
 * ========================================================================= */
#define NIBBLE_EXTENSIBILITY      0x00u
#define BYTE_EXTENSIBILITY        0x01u
#define DEVICE_ID_REQ             0x04u
#define CHANNELIZED_EXTENSIBILITY 0x08u
#define ECP_EXTENSIBILITY         0x10u
#define BECP_EXTENSIBILITY        0x18u
#define ECP_RLE_EXTENSIBILITY     0x30u /* IEEE 1284 ECP with RLE bit (0x20) */
#define EPP_EXTENSIBILITY         0x40u

#define FAMILY_NONE               0x0u
#define FAMILY_REVERSE_NIBBLE     0x1u
#define FAMILY_REVERSE_BYTE       0x2u
#define FAMILY_ECP                0x3u
#define FAMILY_EPP                0x4u
#define FAMILY_BECP               0x5u

/* Mode IDs for parport_mode_* and negotiation helpers */
#define PARPORT_MODE_CENTRONICS       0u
#define PARPORT_MODE_NIBBLE           1u
#define PARPORT_MODE_BYTE             2u
#define PARPORT_MODE_EPP              3u
#define PARPORT_MODE_ECP              4u
#define PARPORT_MODE_ECP_RLE          5u
#define PARPORT_MODE_DEVICE_ID_NIBBLE 6u
#define PARPORT_MODE_BECP             7u

/* P1284_PHASE values (public/ddk/inc/parallel.h) */
#define PHASE_UNKNOWN           0u
#define PHASE_NEGOTIATION       1u
#define PHASE_SETUP             2u
#define PHASE_FORWARD_IDLE      3u
#define PHASE_FORWARD_XFER      4u
#define PHASE_FWD_TO_REV        5u
#define PHASE_REVERSE_IDLE      6u
#define PHASE_REVERSE_XFER      7u
#define PHASE_REV_TO_FWD        8u
#define PHASE_TERMINATE         9u
#define PHASE_DATA_AVAILABLE    10u
#define PHASE_DATA_NOT_AVAIL    11u
#define PHASE_INTERRUPT_HOST    12u

/* Negotiation step result codes */
#define NEG_RESULT_PENDING      0u
#define NEG_RESULT_CONNECTED    1u
#define NEG_RESULT_TIMEOUT_EV2  2u
#define NEG_RESULT_TIMEOUT_EV5  3u
#define NEG_RESULT_TERMINATED   4u
#define NEG_RESULT_BAD_STATE    5u

/* =========================================================================
 * Printer status classifier codes (derived from parport.h PAR_* macros)
 * ========================================================================= */
#define PARPORT_PRINTER_ONLINE       0u
#define PARPORT_PRINTER_PAPER_OUT    1u
#define PARPORT_PRINTER_OFFLINE      2u
#define PARPORT_PRINTER_BUSY         3u
#define PARPORT_PRINTER_TIMEOUT      4u
#define PARPORT_PRINTER_ERROR        5u
#define PARPORT_PRINTER_POWERED_OFF  6u
#define PARPORT_PRINTER_NO_CABLE     7u

/* Bitmask returned by parport_status_flags() */
#define PAR_FLAG_ONLINE         0x01u
#define PAR_FLAG_PAPER_EMPTY    0x02u
#define PAR_FLAG_OFF_LINE       0x04u
#define PAR_FLAG_BUSY           0x08u
#define PAR_FLAG_POWERED_OFF    0x10u
#define PAR_FLAG_NOT_CONNECTED  0x20u
#define PAR_FLAG_NO_CABLE       0x40u
#define PAR_FLAG_OK             0x80u

/* =========================================================================
 * IEEE 1284 Device ID parser constants (utils.c / parport.h)
 * ========================================================================= */
#define PARPORT_DEVID_BUF_CAP   2048u
#define PARPORT_MAX_ID_SIZE     256u /* MAX_ID_SIZE in parport.h */
#define PARPORT_MIN_VALID_DEVID 14u  /* 2 length bytes + "MFG:x;" + "MDL:y;" */

#define DEVID_FIELD_MFG         0u
#define DEVID_FIELD_MDL         1u
#define DEVID_FIELD_CMD         2u
#define DEVID_FIELD_CLS         3u
#define DEVID_FIELD_DES         4u
#define DEVID_FIELD_COUNT       5u

/* =========================================================================
 * Static state (kept static to respect 64 KiB wasm32 stack limit)
 * ========================================================================= */
static uint32_t g_neg_event;
static uint32_t g_neg_phase;
static uint8_t  g_neg_mode;
static uint8_t  g_neg_extensibility;
static uint8_t  g_neg_connected;
static uint8_t  g_neg_terminate_ok;
static uint8_t  g_neg_dcr;
static uint8_t  g_neg_xflag;

static uint8_t  g_devid_raw[PARPORT_DEVID_BUF_CAP];
static uint32_t g_devid_declared_len;
static uint8_t  g_devid_fields[DEVID_FIELD_COUNT][PARPORT_MAX_ID_SIZE];
static uint32_t g_devid_field_lens[DEVID_FIELD_COUNT];

/* =========================================================================
 * Internal helpers (no libc / no memcpy / no memset)
 * ========================================================================= */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t match_key(const uint8_t *key, uint32_t key_len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= key_len) {
            return 0u;
        }
        if (ascii_upper(key[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == key_len) ? 1u : 0u;
}

static uint32_t classify_devid_key(const uint8_t *key, uint32_t key_len) {
    if (match_key(key, key_len, "MFG") || match_key(key, key_len, "MANUFACTURER")) {
        return DEVID_FIELD_MFG;
    }
    if (match_key(key, key_len, "MDL") || match_key(key, key_len, "MODEL")) {
        return DEVID_FIELD_MDL;
    }
    if (match_key(key, key_len, "CMD") || match_key(key, key_len, "COMMAND SET")) {
        return DEVID_FIELD_CMD;
    }
    if (match_key(key, key_len, "CLS") || match_key(key, key_len, "CLASS")) {
        return DEVID_FIELD_CLS;
    }
    if (match_key(key, key_len, "DES") || match_key(key, key_len, "DESCRIPTION")) {
        return DEVID_FIELD_DES;
    }
    return 0xFFFFFFFFu;
}

static uint8_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

/* =========================================================================
 * 1. Status Register (DSR, 0x379) encode / decode
 * ========================================================================= */
WASM_EXPORT uint32_t parport_encode_dsr(
    uint8_t busy,
    uint8_t ack,
    uint8_t paper_end,
    uint8_t select_in,
    uint8_t error
) {
    /* Busy, Ack, and Error are active-low in hardware DSR (parport.h). */
    uint8_t dsr = 0x07u; /* bits 0..2 are reserved/set high on standard LPT */
    if (!busy) {
        dsr |= PAR_STATUS_NOT_BUSY;
    }
    if (!ack) {
        dsr |= PAR_STATUS_NOT_ACK;
    }
    if (paper_end) {
        dsr |= PAR_STATUS_PE;
    }
    if (select_in) {
        dsr |= PAR_STATUS_SLCT;
    }
    if (!error) {
        dsr |= PAR_STATUS_NOT_ERROR;
    }
    return (uint32_t)dsr;
}

WASM_EXPORT uint32_t parport_decode_dsr(uint8_t dsr) {
    uint32_t flags = 0u;
    if ((dsr & PAR_STATUS_NOT_BUSY) == 0u) {
        flags |= DSR_FLAG_BUSY;
    }
    if ((dsr & PAR_STATUS_NOT_ACK) == 0u) {
        flags |= DSR_FLAG_ACK;
    }
    if ((dsr & PAR_STATUS_PE) != 0u) {
        flags |= DSR_FLAG_PAPER_END;
    }
    if ((dsr & PAR_STATUS_SLCT) != 0u) {
        flags |= DSR_FLAG_SELECT_IN;
    }
    if ((dsr & PAR_STATUS_NOT_ERROR) == 0u) {
        flags |= DSR_FLAG_ERROR;
    }
    return flags;
}

WASM_EXPORT uint32_t parport_dsr_is_busy(uint8_t dsr) {
    return ((dsr & PAR_STATUS_NOT_BUSY) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t parport_dsr_is_ack(uint8_t dsr) {
    return ((dsr & PAR_STATUS_NOT_ACK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t parport_dsr_is_paper_end(uint8_t dsr) {
    return ((dsr & PAR_STATUS_PE) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t parport_dsr_is_selected(uint8_t dsr) {
    return ((dsr & PAR_STATUS_SLCT) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t parport_dsr_is_error(uint8_t dsr) {
    return ((dsr & PAR_STATUS_NOT_ERROR) == 0u) ? 1u : 0u;
}

/* =========================================================================
 * 2. Control Register (DCR, 0x37A) encode / decode
 * ========================================================================= */
WASM_EXPORT uint32_t parport_encode_dcr(
    uint8_t strobe,
    uint8_t auto_lf,
    uint8_t init,
    uint8_t select,
    uint8_t irq_en,
    uint8_t bidir
) {
    /*
     * Per NT 5.1 parport.h:
     *   PAR_CONTROL_WR_CONTROL (0xC0) bits stay 1.
     *   PAR_CONTROL_NOT_INIT (0x04) is 0 when init is asserted.
     *   Strobe, AutoLF, Select are inverted on the cable so register 1 = active.
     */
    uint8_t dcr = DCR_RESERVED;
    if (strobe) {
        dcr |= DCR_STROBE;
    }
    if (auto_lf) {
        dcr |= DCR_AUTOFEED;
    }
    if (!init) {
        dcr |= DCR_NOT_INIT;
    }
    if (select) {
        dcr |= DCR_SELECT_IN;
    }
    if (irq_en) {
        dcr |= DCR_ACKINT_ENABLED;
    }
    if (bidir) {
        dcr |= DCR_DIRECTION;
    }
    return (uint32_t)dcr;
}

WASM_EXPORT uint32_t parport_decode_dcr(uint8_t dcr) {
    uint32_t flags = 0u;
    if ((dcr & DCR_STROBE) != 0u) {
        flags |= DCR_FLAG_STROBE;
    }
    if ((dcr & DCR_AUTOFEED) != 0u) {
        flags |= DCR_FLAG_AUTO_LF;
    }
    if ((dcr & DCR_NOT_INIT) == 0u) {
        flags |= DCR_FLAG_INIT;
    }
    if ((dcr & DCR_SELECT_IN) != 0u) {
        flags |= DCR_FLAG_SELECT;
    }
    if ((dcr & DCR_ACKINT_ENABLED) != 0u) {
        flags |= DCR_FLAG_IRQ_EN;
    }
    if ((dcr & DCR_DIRECTION) != 0u) {
        flags |= DCR_FLAG_BIDIR;
    }
    return flags;
}

/* Matches SET_DCR(b5,b4,b3,b2,b1,b0) macro in public/ddk/inc/parallel.h */
WASM_EXPORT uint32_t parport_set_dcr(
    uint8_t dir,
    uint8_t irq_en,
    uint8_t sel_in,
    uint8_t n_init,
    uint8_t n_autofd,
    uint8_t n_strobe
) {
    uint8_t dcr = 0u;
    if (dir)       { dcr |= 0x20u; }
    if (irq_en)    { dcr |= 0x10u; }
    if (!sel_in)   { dcr |= 0x08u; }
    if (n_init)    { dcr |= 0x04u; }
    if (!n_autofd) { dcr |= 0x02u; }
    if (!n_strobe) { dcr |= 0x01u; }
    return (uint32_t)dcr;
}

WASM_EXPORT uint32_t parport_dcr_neutral(void) {
    return (uint32_t)DCR_NEUTRAL;
}

/* =========================================================================
 * 3. ECP Extended Control Register (ECR) encode / decode
 * ========================================================================= */
WASM_EXPORT uint32_t parport_encode_ecr(
    uint8_t mode,
    uint8_t err_int_disabled,
    uint8_t dma_en,
    uint8_t svc_int_disabled,
    uint8_t fifo_full,
    uint8_t fifo_empty
) {
    uint8_t ecr = (uint8_t)((mode & 0x07u) << ECR_MODE_SHIFT);
    if (err_int_disabled) { ecr |= ECR_ERRINT_DISABLED; }
    if (dma_en)           { ecr |= ECR_DMA_ENABLED; }
    if (svc_int_disabled) { ecr |= ECR_SVC_INT_DISABLED; }
    if (fifo_full)        { ecr |= ECR_FIFO_FULL; }
    if (fifo_empty)       { ecr |= ECR_FIFO_EMPTY; }
    return (uint32_t)ecr;
}

WASM_EXPORT uint32_t parport_decode_ecr(uint8_t ecr) {
    /*
     * Packed return value:
     *   bits 0..2: P1284_HW_MODE (0..7)
     *   bit 3:     err_int_disabled (ECR bit 4)
     *   bit 4:     dma_en           (ECR bit 3)
     *   bit 5:     svc_int_disabled (ECR bit 2)
     *   bit 6:     fifo_full        (ECR bit 1)
     *   bit 7:     fifo_empty       (ECR bit 0)
     */
    uint32_t out = (uint32_t)((ecr >> ECR_MODE_SHIFT) & 0x07u);
    if (ecr & ECR_ERRINT_DISABLED)  { out |= (1u << 3u); }
    if (ecr & ECR_DMA_ENABLED)      { out |= (1u << 4u); }
    if (ecr & ECR_SVC_INT_DISABLED) { out |= (1u << 5u); }
    if (ecr & ECR_FIFO_FULL)        { out |= (1u << 6u); }
    if (ecr & ECR_FIFO_EMPTY)       { out |= (1u << 7u); }
    return out;
}

WASM_EXPORT uint32_t parport_ecr_get_mode(uint8_t ecr) {
    return (uint32_t)((ecr >> ECR_MODE_SHIFT) & 0x07u);
}

WASM_EXPORT uint32_t parport_ecr_get_fifo_state(uint8_t ecr) {
    return (uint32_t)(ecr & ECR_FIFO_MASK);
}

WASM_EXPORT uint32_t parport_ecr_default_for_mode(uint8_t mode) {
    /* Error and service interrupts disabled, DMA disabled (parallel.h). */
    return (uint32_t)(((mode & 0x07u) << ECR_MODE_SHIFT) |
                      ECR_ERRINT_DISABLED |
                      ECR_SVC_INT_DISABLED);
}

/* =========================================================================
 * 4. IEEE 1284 Extensibility Byte, Negotiation State Machine & Fallback
 * ========================================================================= */
WASM_EXPORT uint32_t parport_mode_extensibility(uint8_t mode) {
    switch (mode) {
        case PARPORT_MODE_NIBBLE:           return NIBBLE_EXTENSIBILITY;
        case PARPORT_MODE_BYTE:             return BYTE_EXTENSIBILITY;
        case PARPORT_MODE_EPP:              return EPP_EXTENSIBILITY;
        case PARPORT_MODE_ECP:              return ECP_EXTENSIBILITY;
        case PARPORT_MODE_ECP_RLE:          return ECP_RLE_EXTENSIBILITY;
        case PARPORT_MODE_DEVICE_ID_NIBBLE: return (NIBBLE_EXTENSIBILITY | DEVICE_ID_REQ);
        case PARPORT_MODE_BECP:             return BECP_EXTENSIBILITY;
        case PARPORT_MODE_CENTRONICS:
        default:                            return 0xFFu;
    }
}

WASM_EXPORT uint32_t parport_mode_family(uint8_t mode) {
    switch (mode) {
        case PARPORT_MODE_NIBBLE:
        case PARPORT_MODE_DEVICE_ID_NIBBLE: return FAMILY_REVERSE_NIBBLE;
        case PARPORT_MODE_BYTE:             return FAMILY_REVERSE_BYTE;
        case PARPORT_MODE_EPP:              return FAMILY_EPP;
        case PARPORT_MODE_ECP:
        case PARPORT_MODE_ECP_RLE:          return FAMILY_ECP;
        case PARPORT_MODE_BECP:             return FAMILY_BECP;
        case PARPORT_MODE_CENTRONICS:
        default:                            return FAMILY_NONE;
    }
}

WASM_EXPORT uint32_t parport_neg_reset(void) {
    g_neg_event = 0u;
    g_neg_phase = PHASE_FORWARD_IDLE;
    g_neg_mode = PARPORT_MODE_CENTRONICS;
    g_neg_extensibility = 0xFFu;
    g_neg_connected = 0u;
    g_neg_terminate_ok = 0u;
    g_neg_dcr = DCR_NEUTRAL;
    g_neg_xflag = 0u;
    return g_neg_phase;
}

/*
 * Start IEEE 1284 negotiation (IeeeEnter1284Mode in ieee1284.c):
 *   Pre-State 0 -> Host State 0 (extensibility byte on data bus) ->
 *   Host State 1 (SelectIn=High, HostAck=Low, HostClk=High).
 */
WASM_EXPORT uint32_t parport_neg_begin(uint8_t mode) {
    uint32_t ext = parport_mode_extensibility(mode);
    if (ext == 0xFFu) {
        /* Centronics is compatibility mode and cannot be negotiated. */
        g_neg_event = 0u;
        g_neg_phase = PHASE_UNKNOWN;
        g_neg_mode = mode;
        g_neg_extensibility = 0xFFu;
        g_neg_connected = 0u;
        g_neg_terminate_ok = 0u;
        g_neg_dcr = DCR_NEUTRAL;
        return NEG_RESULT_BAD_STATE;
    }
    g_neg_mode = mode;
    g_neg_extensibility = (uint8_t)ext;
    g_neg_connected = 0u;
    g_neg_terminate_ok = 0u;
    g_neg_phase = PHASE_NEGOTIATION;
    g_neg_event = 2u; /* Waiting for Periph State 2 response */
    /* Host State 1: DIR=0, IRQEN=0, 1284/SelectIn=1(active->0), nInit=1, HostAck=0(active->1), HostClk=1(inactive->0) */
    g_neg_dcr = (uint8_t)(DCR_RESERVED | 0x06u);
    return NEG_RESULT_PENDING;
}

/*
 * Advance IEEE 1284 negotiation using current DSR reading (ieee1284.c).
 *   Event 2 (Periph State 2):
 *     PtrClk = Low (0), AckDataReq = High (1), XFlag = High (1), nDataAvail = High (1)
 *     Then Host State 3 (strobe extensibility) and Host State 4 (HostAck=High, HostClk=High).
 *   Event 5/6 (Periph State 5/6):
 *     PtrClk = High (1) -> negotiation succeeded, PHASE_NEGOTIATION / Connected = 1.
 */
WASM_EXPORT uint32_t parport_neg_step(uint8_t dsr) {
    if (g_neg_event == 2u) {
        uint8_t mask = (DSR_PTR_CLK | DSR_ACK_DATA_REQ | DSR_XFLAG | DSR_NOT_DATA_AVAIL);
        uint8_t want = (DSR_ACK_DATA_REQ | DSR_XFLAG | DSR_NOT_DATA_AVAIL);
        if ((dsr & mask) != want) {
            /* Abort back to compatibility mode (ieee1284.c Event 2 timeout). */
            g_neg_dcr = DCR_NEUTRAL;
            g_neg_phase = PHASE_UNKNOWN;
            g_neg_connected = 0u;
            g_neg_terminate_ok = 0u;
            g_neg_event = 0u;
            return NEG_RESULT_TIMEOUT_EV2;
        }
        /* Advance through Host State 3 (strobe) -> Host State 4 (wait for Event 5/6). */
        g_neg_dcr = (uint8_t)(DCR_RESERVED | 0x04u);
        g_neg_event = 5u;
        return NEG_RESULT_PENDING;
    }

    if (g_neg_event == 5u) {
        if ((dsr & DSR_PTR_CLK) == 0u) {
            /* Periph State 5/6 timeout (ieee1284.c). */
            g_neg_dcr = DCR_NEUTRAL;
            g_neg_phase = PHASE_UNKNOWN;
            g_neg_connected = 0u;
            g_neg_terminate_ok = 0u;
            g_neg_event = 0u;
            return NEG_RESULT_TIMEOUT_EV5;
        }
        g_neg_xflag = (dsr & DSR_XFLAG) ? 1u : 0u;
        g_neg_connected = 1u;
        g_neg_terminate_ok = 1u;
        g_neg_event = 6u;
        g_neg_phase = PHASE_NEGOTIATION;
        return NEG_RESULT_CONNECTED;
    }

    if (g_neg_connected) {
        return NEG_RESULT_CONNECTED;
    }
    return NEG_RESULT_BAD_STATE;
}

/*
 * Terminate active IEEE 1284 mode back to compatibility mode
 * (IeeeTerminate1284Mode in ieee1284.c: Events 22..28).
 */
WASM_EXPORT uint32_t parport_neg_terminate(uint8_t dsr) {
    if (g_neg_phase == PHASE_TERMINATE) {
        g_neg_event = 28u;
        g_neg_connected = 0u;
        g_neg_terminate_ok = 0u;
        g_neg_mode = PARPORT_MODE_CENTRONICS;
        g_neg_dcr = DCR_NEUTRAL;
        return NEG_RESULT_TERMINATED;
    }

    /* Event 22: drop 1284/SelectIn low, HostAck high, HostClk high. */
    g_neg_event = 22u;
    g_neg_dcr = DCR_NEUTRAL;

    /* Event 23/24: check PtrClk low; check XFlag for Nibble/Byte/ECP/BECP. */
    g_neg_event = 23u;
    {
        uint32_t fam = parport_mode_family(g_neg_mode);
        uint8_t use_xflag = (fam == FAMILY_REVERSE_NIBBLE ||
                             fam == FAMILY_REVERSE_BYTE ||
                             fam == FAMILY_ECP ||
                             fam == FAMILY_BECP) ? 1u : 0u;
        if ((dsr & DSR_PTR_CLK) != 0u) {
            /* Force compatibility idle (Event 28) as NT 5.1 does on Event 23/24 fail. */
            g_neg_event = 28u;
        } else if (use_xflag && (((dsr & DSR_XFLAG) ? 1u : 0u) != g_neg_xflag)) {
            g_neg_event = 28u;
        } else {
            /* Events 25 -> 27 -> 28 complete cleanly. */
            g_neg_event = 28u;
        }
    }

    g_neg_phase = PHASE_TERMINATE;
    g_neg_connected = 0u;
    g_neg_terminate_ok = 0u;
    g_neg_mode = PARPORT_MODE_CENTRONICS;
    g_neg_extensibility = 0xFFu;
    return NEG_RESULT_TERMINATED;
}

WASM_EXPORT uint32_t parport_neg_get_phase(void) {
    return g_neg_phase;
}

WASM_EXPORT uint32_t parport_neg_get_event(void) {
    return g_neg_event;
}

WASM_EXPORT uint32_t parport_neg_is_connected(void) {
    return (uint32_t)g_neg_connected;
}

WASM_EXPORT uint32_t parport_neg_get_extensibility(void) {
    return (uint32_t)g_neg_extensibility;
}

WASM_EXPORT uint32_t parport_neg_get_dcr(void) {
    return (uint32_t)g_neg_dcr;
}

/*
 * Mode fallback helper matching NT 5.1 afpForward[] / arpReverse[] ordering:
 *   BECP -> ECP_RLE -> ECP -> EPP -> BYTE -> NIBBLE -> CENTRONICS
 * supported_mask / bad_mask use bit (1u << mode).
 */
WASM_EXPORT uint32_t parport_mode_fallback(
    uint8_t current_mode,
    uint32_t supported_mask,
    uint32_t bad_mask
) {
    static const uint8_t order[7] = {
        PARPORT_MODE_BECP,
        PARPORT_MODE_ECP_RLE,
        PARPORT_MODE_ECP,
        PARPORT_MODE_EPP,
        PARPORT_MODE_BYTE,
        PARPORT_MODE_NIBBLE,
        PARPORT_MODE_CENTRONICS
    };
    uint32_t usable = supported_mask & ~bad_mask;
    uint32_t found_current = 0u;
    uint32_t i;

    for (i = 0u; i < 7u; i++) {
        uint8_t candidate = order[i];
        if (!found_current) {
            if (candidate == current_mode) {
                found_current = 1u;
            }
            continue;
        }
        if (candidate == PARPORT_MODE_CENTRONICS) {
            return PARPORT_MODE_CENTRONICS;
        }
        if ((usable & (1u << candidate)) != 0u) {
            return (uint32_t)candidate;
        }
    }
    return PARPORT_MODE_CENTRONICS;
}

/* =========================================================================
 * 5. IEEE 1284 Device ID string parser (utils.c: P4ReadRawIeee1284DeviceId)
 * ========================================================================= */
WASM_EXPORT uint32_t parport_devid_buf_ptr(void) {
    return (uint32_t)(&g_devid_raw[0]);
}

WASM_EXPORT uint32_t parport_devid_buf_cap(void) {
    return PARPORT_DEVID_BUF_CAP;
}

WASM_EXPORT uint32_t parport_devid_declared_len(void) {
    return g_devid_declared_len;
}

WASM_EXPORT uint32_t parport_devid_field_ptr(uint8_t field_id) {
    if (field_id >= DEVID_FIELD_COUNT) {
        return 0u;
    }
    return (uint32_t)(&g_devid_fields[field_id][0]);
}

WASM_EXPORT uint32_t parport_devid_field_len(uint8_t field_id) {
    if (field_id >= DEVID_FIELD_COUNT) {
        return 0u;
    }
    return g_devid_field_lens[field_id];
}

/*
 * Parse IEEE 1284 Device ID placed in parport_devid_buf_ptr().
 * Format: 2-byte big-endian length prefix followed by semicolon-separated
 * KEY:VALUE pairs (MFG, MDL, CMD, CLS, DES).
 * Returns bitmask of parsed fields (bit 0..4), or 0 if invalid.
 */
WASM_EXPORT uint32_t parport_devid_parse(uint32_t raw_len) {
    uint32_t i;
    uint32_t high_len;
    uint32_t low_len;
    uint32_t declared_len;
    uint32_t end_pos;
    uint32_t pos;
    uint32_t found_mask = 0u;

    for (i = 0u; i < DEVID_FIELD_COUNT; i++) {
        g_devid_field_lens[i] = 0u;
        zero_bytes(g_devid_fields[i], PARPORT_MAX_ID_SIZE);
    }
    g_devid_declared_len = 0u;

    if (raw_len < PARPORT_MIN_VALID_DEVID) {
        return 0u;
    }
    if (raw_len > PARPORT_DEVID_BUF_CAP) {
        raw_len = PARPORT_DEVID_BUF_CAP;
    }

    high_len = (uint32_t)g_devid_raw[0];
    low_len  = (uint32_t)g_devid_raw[1];
    /* Match utils.c sanity check: reject bogus high length byte > 2. */
    if (high_len > 2u) {
        return 0u;
    }

    declared_len = (high_len << 8u) | low_len;
    g_devid_declared_len = declared_len;

    if (declared_len < PARPORT_MIN_VALID_DEVID) {
        return 0u;
    }

    end_pos = (declared_len <= raw_len) ? declared_len : raw_len;
    pos = 2u;

    while (pos < end_pos) {
        uint32_t key_start;
        uint32_t key_end;
        uint32_t val_start;
        uint32_t val_end;
        uint32_t field_id;

        while (pos < end_pos && (is_space(g_devid_raw[pos]) || g_devid_raw[pos] == (uint8_t)';')) {
            pos++;
        }
        if (pos >= end_pos || g_devid_raw[pos] == 0u) {
            break;
        }

        key_start = pos;
        while (pos < end_pos && g_devid_raw[pos] != (uint8_t)':' &&
               g_devid_raw[pos] != (uint8_t)';' && g_devid_raw[pos] != 0u) {
            pos++;
        }
        if (pos >= end_pos || g_devid_raw[pos] != (uint8_t)':') {
            while (pos < end_pos && g_devid_raw[pos] != (uint8_t)';' && g_devid_raw[pos] != 0u) {
                pos++;
            }
            continue;
        }

        key_end = pos;
        while (key_end > key_start && is_space(g_devid_raw[key_end - 1u])) {
            key_end--;
        }

        pos++; /* skip ':' */
        while (pos < end_pos && is_space(g_devid_raw[pos])) {
            pos++;
        }
        val_start = pos;
        while (pos < end_pos && g_devid_raw[pos] != (uint8_t)';' && g_devid_raw[pos] != 0u) {
            pos++;
        }
        val_end = pos;
        while (val_end > val_start && is_space(g_devid_raw[val_end - 1u])) {
            val_end--;
        }

        field_id = classify_devid_key(&g_devid_raw[key_start], key_end - key_start);
        if (field_id < DEVID_FIELD_COUNT) {
            uint32_t vlen = val_end - val_start;
            if (vlen >= PARPORT_MAX_ID_SIZE) {
                vlen = PARPORT_MAX_ID_SIZE - 1u;
            }
            for (i = 0u; i < vlen; i++) {
                g_devid_fields[field_id][i] = g_devid_raw[val_start + i];
            }
            g_devid_fields[field_id][vlen] = 0u;
            g_devid_field_lens[field_id] = vlen;
            found_mask |= (1u << field_id);
        }

        if (pos < end_pos && g_devid_raw[pos] == (uint8_t)';') {
            pos++;
        }
    }

    return found_mask;
}

/* =========================================================================
 * 6. Printer ready / error status classifier (parport.h PAR_* macros)
 * ========================================================================= */
WASM_EXPORT uint32_t parport_status_flags(uint8_t dsr) {
    uint32_t flags = 0u;
    uint8_t not_err  = (dsr & PAR_STATUS_NOT_ERROR) ? 1u : 0u;
    uint8_t slct     = (dsr & PAR_STATUS_SLCT) ? 1u : 0u;
    uint8_t pe       = (dsr & PAR_STATUS_PE) ? 1u : 0u;
    uint8_t not_ack  = (dsr & PAR_STATUS_NOT_ACK) ? 1u : 0u;
    uint8_t not_busy = (dsr & PAR_STATUS_NOT_BUSY) ? 1u : 0u;

    if (not_err && not_busy && !pe && slct)                    { flags |= PAR_FLAG_ONLINE; }
    if (pe)                                                    { flags |= PAR_FLAG_PAPER_EMPTY; }
    if (not_err && !not_busy && !slct)                         { flags |= PAR_FLAG_OFF_LINE; }
    if (!not_busy && not_err)                                  { flags |= PAR_FLAG_BUSY; }
    if (!not_err && !not_ack && not_busy)                      { flags |= PAR_FLAG_POWERED_OFF; }
    if (not_err && not_busy && !slct)                          { flags |= PAR_FLAG_NOT_CONNECTED; }
    if (!not_busy && not_ack && pe && slct && not_err)         { flags |= PAR_FLAG_NO_CABLE; }
    if (not_err && !pe && not_busy)                            { flags |= PAR_FLAG_OK; }
    return flags;
}

WASM_EXPORT uint32_t parport_classify_printer_status(uint8_t dsr, uint8_t timed_out) {
    uint32_t flags;
    if (timed_out) {
        return PARPORT_PRINTER_TIMEOUT;
    }
    flags = parport_status_flags(dsr);
    if (flags & PAR_FLAG_NO_CABLE)      { return PARPORT_PRINTER_NO_CABLE; }
    if (flags & PAR_FLAG_POWERED_OFF)   { return PARPORT_PRINTER_POWERED_OFF; }
    if (flags & PAR_FLAG_PAPER_EMPTY)   { return PARPORT_PRINTER_PAPER_OUT; }
    if (flags & PAR_FLAG_OFF_LINE)      { return PARPORT_PRINTER_OFFLINE; }
    if (flags & PAR_FLAG_NOT_CONNECTED) { return PARPORT_PRINTER_OFFLINE; }
    if ((dsr & PAR_STATUS_NOT_ERROR) == 0u) {
        return PARPORT_PRINTER_ERROR;
    }
    if (flags & PAR_FLAG_BUSY)          { return PARPORT_PRINTER_BUSY; }
    if (flags & PAR_FLAG_ONLINE)        { return PARPORT_PRINTER_ONLINE; }
    return PARPORT_PRINTER_OFFLINE;
}
