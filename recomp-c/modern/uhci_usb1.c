/*
 * Standalone freestanding wasm32 Intel UHCI USB 1.1 Host Controller
 * (82371SB PIIX3, PCI 8086:7020) register bank, Frame List pointer codec,
 * 16-byte Transfer Descriptor (TD) codec, 8-byte Queue Head (QH) codec,
 * PID/status helpers, and schedule walker.
 *
 * Implements:
 *   - UHCI BAR4 I/O register bank (offset 0x00..0x1F):
 *       0x00 USBCMD    (RW; RS, HCRESET, GRESET, EGSM, FGR, SWDBG, CF, MAXP)
 *       0x02 USBSTS    (bits 0..4 W1C: USBINT, USBERRINT, RD, HSE, HCPE;
 *                       bit 5 RO: HCHALTED)
 *       0x04 USBINTR   (RW bits 0..3: TIMEOUT, RESUME, IOC, SP)
 *       0x06 FRNUM     (RW 11-bit frame counter 0..2047)
 *       0x08 FRBASEADD (RW 4 KiB-aligned 32-bit Frame List base address)
 *       0x0C SOFMOD    (RW 8-bit Start-of-Frame modify, default 0x40)
 *       0x10 PORTSC1   (CCS, CSC W1C, PE, PEC W1C, LINE_DPLUS, RD, bit7=1,
 *                       LSDA, PR, SUSP)
 *       0x12 PORTSC2   (same layout; unattached port keeps bit7=1 and only
 *                       allows W1C on CSC/PEC)
 *   - Frame List 32-bit pointer encode/decode (T, Q, VF, 16-byte aligned addr)
 *   - 16-byte Transfer Descriptor (TD) little-endian encode/decode:
 *       link pointer, ctrl/status (actLen, status, IOC, ISO, LS, C_ERR, SPD),
 *       token (PID SETUP/IN/OUT, devAddr, endpt, D toggle, maxLen), buf ptr
 *   - 8-byte Queue Head (QH) little-endian encode/decode (head & elem links)
 *   - USB PID and TD status helpers
 *   - UHCI 1 ms frame schedule walker over caller-supplied guest RAM buffer
 *   - Deterministic binary state save/restore
 *
 * Repository origins:
 *   - src/dos/usbTablet.ts (UHCI_REG_*, UHCI_CMD_*, UHCI_STS_*, UHCI_INTR_*,
 *     UHCI_PORT_*, UHCI_TD_CTRL_*, USB_PID_*, in8/out8/in16/out16/in32/out32,
 *     portWrite, processFrame)
 *   - rust/crates/vibe-dev/src/usb_tablet.rs (UsbHidTablet UHCI register
 *     bank and frame list schedule walker)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin).
 *   - All 8-bit parameters use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#define UHCI_MODULE_VERSION         0x00010000u
#define UHCI_STATE_MAGIC            0x49434855u /* "UHCI" little-endian */
#define UHCI_STATE_SIZE             40u

/* PCI identity and default BAR4 window. */
#define UHCI_VENDOR_ID              0x8086u
#define UHCI_DEVICE_ID              0x7020u
#define UHCI_DEFAULT_IO_BASE        0xC200u
#define UHCI_IO_SIZE                0x20u
#define UHCI_DEFAULT_IRQ            10u

/* Register offsets relative to BAR4 I/O base. */
#define UHCI_REG_USBCMD             0x00u
#define UHCI_REG_USBSTS             0x02u
#define UHCI_REG_USBINTR            0x04u
#define UHCI_REG_FRNUM              0x06u
#define UHCI_REG_FRBASEADD          0x08u
#define UHCI_REG_SOFMOD             0x0Cu
#define UHCI_REG_PORTSC1            0x10u
#define UHCI_REG_PORTSC2            0x12u

/* USBCMD bits. */
#define UHCI_CMD_RS                 0x0001u
#define UHCI_CMD_HCRESET            0x0002u
#define UHCI_CMD_GRESET             0x0004u
#define UHCI_CMD_EGSM               0x0008u
#define UHCI_CMD_FGR                0x0010u
#define UHCI_CMD_SWDBG              0x0020u
#define UHCI_CMD_CF                 0x0040u
#define UHCI_CMD_MAXP               0x0080u

/* USBSTS bits. */
#define UHCI_STS_USBINT             0x0001u
#define UHCI_STS_USBERRINT          0x0002u
#define UHCI_STS_RD                 0x0004u
#define UHCI_STS_HSE                0x0008u
#define UHCI_STS_HCPE               0x0010u
#define UHCI_STS_HCHALTED           0x0020u
#define UHCI_STS_W1C_MASK           0x001Fu

/* USBINTR bits. */
#define UHCI_INTR_TIMEOUT           0x0001u
#define UHCI_INTR_RESUME            0x0002u
#define UHCI_INTR_IOC               0x0004u
#define UHCI_INTR_SP                0x0008u
#define UHCI_INTR_MASK              0x000Fu

/* PORTSC bits. */
#define UHCI_PORT_CCS               0x0001u
#define UHCI_PORT_CSC               0x0002u
#define UHCI_PORT_PE                0x0004u
#define UHCI_PORT_PEC               0x0008u
#define UHCI_PORT_LINE_DPLUS        0x0010u
#define UHCI_PORT_LINE_DMINUS       0x0020u
#define UHCI_PORT_RD                0x0040u
#define UHCI_PORT_ALWAYS_ONE        0x0080u
#define UHCI_PORT_LSDA              0x0100u
#define UHCI_PORT_PR                0x0200u
#define UHCI_PORT_SUSP              0x1000u

/* Frame List / Link pointer bits. */
#define UHCI_LINK_T                 0x00000001u
#define UHCI_LINK_Q                 0x00000002u
#define UHCI_LINK_VF                0x00000004u
#define UHCI_LINK_ADDR_MASK         0xFFFFFFF0u

/* TD Control & Status bits. */
#define UHCI_TD_CTRL_ACTLEN_MASK    0x000007FFu
#define UHCI_TD_CTRL_BITSTUFF       0x00020000u
#define UHCI_TD_CTRL_CRC_TIMEOUT    0x00040000u
#define UHCI_TD_CTRL_NAK            0x00080000u
#define UHCI_TD_CTRL_BABBLE         0x00100000u
#define UHCI_TD_CTRL_DBUFFER        0x00200000u
#define UHCI_TD_CTRL_STALLED        0x00400000u
#define UHCI_TD_CTRL_ACTIVE         0x00800000u
#define UHCI_TD_CTRL_IOC            0x01000000u
#define UHCI_TD_CTRL_ISO            0x02000000u
#define UHCI_TD_CTRL_LS             0x04000000u
#define UHCI_TD_CTRL_CERR_SHIFT     27u
#define UHCI_TD_CTRL_CERR_MASK      0x18000000u
#define UHCI_TD_CTRL_SPD            0x20000000u
#define UHCI_TD_CTRL_STATUS_MASK    0x00FF0000u
#define UHCI_TD_CTRL_FATAL_MASK     (UHCI_TD_CTRL_BITSTUFF | \
                                     UHCI_TD_CTRL_CRC_TIMEOUT | \
                                     UHCI_TD_CTRL_BABBLE | \
                                     UHCI_TD_CTRL_DBUFFER | \
                                     UHCI_TD_CTRL_STALLED)

/* TD Token fields. */
#define UHCI_TD_TOKEN_PID_MASK      0x000000FFu
#define UHCI_TD_TOKEN_DEVADDR_SHIFT 8u
#define UHCI_TD_TOKEN_DEVADDR_MASK  0x00007F00u
#define UHCI_TD_TOKEN_ENDPT_SHIFT   15u
#define UHCI_TD_TOKEN_ENDPT_MASK    0x00078000u
#define UHCI_TD_TOKEN_TOGGLE_SHIFT  19u
#define UHCI_TD_TOKEN_TOGGLE_MASK   0x00080000u
#define UHCI_TD_TOKEN_MAXLEN_SHIFT  21u
#define UHCI_TD_TOKEN_MAXLEN_MASK   0xFFE00000u

/* USB PIDs (8-bit with inverted high nibble). */
#define USB_PID_SETUP               0x2Du
#define USB_PID_IN                  0x69u
#define USB_PID_OUT                 0xE1u

/* Structure sizes and schedule limits. */
#define UHCI_FRAME_LIST_ENTRIES     1024u
#define UHCI_FRNUM_MASK             0x07FFu
#define UHCI_TD_SIZE                16u
#define UHCI_QH_SIZE                8u
#define UHCI_DEFAULT_SOFMOD         0x40u
#define UHCI_MAX_WALK_STEPS         256u
#define UHCI_MAX_QH_STEPS           64u

typedef struct {
    WORD  usb_cmd;
    WORD  usb_sts;
    WORD  usb_intr;
    WORD  fr_num;
    DWORD fr_base_add;
    BYTE  sof_mod;
    BYTE  port_attached[2];
    BYTE  port_low_speed[2];
    WORD  port_sc[2];
    BYTE  port_reset_edge[2];
    BYTE  global_reset_latched;
} UhciState;

static UhciState g_uhci = {
    0u,
    UHCI_STS_HCHALTED,
    0u,
    0u,
    0u,
    UHCI_DEFAULT_SOFMOD,
    { 1u, 1u },
    { 0u, 0u },
    {
        UHCI_PORT_CCS | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE,
        UHCI_PORT_CCS | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE
    },
    { 0u, 0u },
    0u
};

/* Little-endian memory helpers (no libc calls). */
INTERNAL DWORD read_le32(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL WORD build_idle_portsc(DWORD port_index) {
    if (port_index >= 2u || g_uhci.port_attached[port_index] == 0u) {
        return UHCI_PORT_ALWAYS_ONE;
    }
    if (g_uhci.port_low_speed[port_index] != 0u) {
        return (WORD)(UHCI_PORT_CCS | UHCI_PORT_LINE_DMINUS |
                      UHCI_PORT_LSDA | UHCI_PORT_ALWAYS_ONE);
    }
    return (WORD)(UHCI_PORT_CCS | UHCI_PORT_LINE_DPLUS | UHCI_PORT_ALWAYS_ONE);
}

INTERNAL WORD apply_port_write(DWORD port_index, WORD cur, WORD v) {
    DWORD attached = g_uhci.port_attached[port_index] != 0u;
    if (!attached) {
        /* Unattached port: only allow clearing W1C change bits. */
        DWORD next = (DWORD)cur & ~((DWORD)v & (UHCI_PORT_CSC | UHCI_PORT_PEC));
        return (WORD)((next | UHCI_PORT_ALWAYS_ONE) & 0xFFFFu);
    }

    DWORD prev_reset = (cur & UHCI_PORT_PR) != 0u;
    DWORD next_reset = (v & UHCI_PORT_PR) != 0u;

    /* Clear W1C change bits (CSC, PEC). */
    DWORD next = (DWORD)cur & ~((DWORD)v & (UHCI_PORT_CSC | UHCI_PORT_PEC));

    /* Update PE (cleared while PR is asserted); record PEC on transition. */
    DWORD prev_pe = (next & UHCI_PORT_PE) != 0u;
    DWORD want_pe = ((v & UHCI_PORT_PE) != 0u) && !next_reset;
    if (want_pe) {
        next |= UHCI_PORT_PE;
    } else {
        next &= ~(DWORD)UHCI_PORT_PE;
    }
    if (prev_pe != want_pe) {
        next |= UHCI_PORT_PEC;
    }

    if (next_reset) {
        next |= UHCI_PORT_PR;
        next &= ~(DWORD)UHCI_PORT_PE;
    } else {
        next &= ~(DWORD)UHCI_PORT_PR;
    }

    if ((v & UHCI_PORT_SUSP) != 0u) {
        next |= UHCI_PORT_SUSP;
    } else {
        next &= ~(DWORD)(UHCI_PORT_SUSP | UHCI_PORT_RD);
    }

    if (prev_reset && !next_reset) {
        g_uhci.port_reset_edge[port_index] = 1u;
    }

    DWORD line_bits = g_uhci.port_low_speed[port_index] != 0u
        ? (UHCI_PORT_LINE_DMINUS | UHCI_PORT_LSDA)
        : UHCI_PORT_LINE_DPLUS;
    next = (next & ~(DWORD)(UHCI_PORT_LINE_DPLUS | UHCI_PORT_LINE_DMINUS | UHCI_PORT_LSDA))
           | UHCI_PORT_CCS | line_bits | UHCI_PORT_ALWAYS_ONE;

    return (WORD)(next & 0xFFFFu);
}

/* ========================================================================
 * Controller lifecycle and metadata
 * ======================================================================== */

WASM_EXPORT DWORD uhci_version(void) {
    return UHCI_MODULE_VERSION;
}

WASM_EXPORT DWORD uhci_pci_id(void) {
    return ((DWORD)UHCI_DEVICE_ID << 16) | (DWORD)UHCI_VENDOR_ID;
}

WASM_EXPORT void uhci_reset(void) {
    g_uhci.usb_cmd = 0u;
    g_uhci.usb_sts = UHCI_STS_HCHALTED;
    g_uhci.usb_intr = 0u;
    g_uhci.fr_num = 0u;
    g_uhci.fr_base_add = 0u;
    g_uhci.sof_mod = UHCI_DEFAULT_SOFMOD;
    g_uhci.port_sc[0] = build_idle_portsc(0u);
    g_uhci.port_sc[1] = build_idle_portsc(1u);
    g_uhci.port_reset_edge[0] = 0u;
    g_uhci.port_reset_edge[1] = 0u;
    g_uhci.global_reset_latched = 0u;
}

WASM_EXPORT void uhci_set_port_attached(DWORD port_index, DWORD attached, DWORD low_speed) {
    if (port_index >= 2u) {
        return;
    }
    BYTE prev = g_uhci.port_attached[port_index];
    BYTE next = (attached != 0u) ? 1u : 0u;
    g_uhci.port_attached[port_index] = next;
    g_uhci.port_low_speed[port_index] = (next && low_speed != 0u) ? 1u : 0u;

    WORD base = build_idle_portsc(port_index);
    if (prev != next) {
        base |= UHCI_PORT_CSC;
        g_uhci.port_reset_edge[port_index] = 0u;
    }
    g_uhci.port_sc[port_index] = base;
}

WASM_EXPORT DWORD uhci_is_running(void) {
    return ((g_uhci.usb_cmd & UHCI_CMD_RS) != 0u &&
            (g_uhci.usb_cmd & UHCI_CMD_EGSM) == 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_irq_asserted(void) {
    DWORD sts = g_uhci.usb_sts;
    DWORD intr = g_uhci.usb_intr;
    if ((sts & (UHCI_STS_HSE | UHCI_STS_HCPE)) != 0u) {
        return 1u;
    }
    if ((sts & UHCI_STS_USBINT) != 0u &&
        (intr & (UHCI_INTR_IOC | UHCI_INTR_SP)) != 0u) {
        return 1u;
    }
    if ((sts & UHCI_STS_USBERRINT) != 0u &&
        (intr & UHCI_INTR_TIMEOUT) != 0u) {
        return 1u;
    }
    if ((sts & UHCI_STS_RD) != 0u &&
        (intr & UHCI_INTR_RESUME) != 0u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT DWORD uhci_take_port_reset_edge(DWORD port_index) {
    if (port_index >= 2u) {
        return 0u;
    }
    DWORD val = g_uhci.port_reset_edge[port_index];
    g_uhci.port_reset_edge[port_index] = 0u;
    return val;
}

WASM_EXPORT DWORD uhci_take_global_reset(void) {
    DWORD val = g_uhci.global_reset_latched;
    g_uhci.global_reset_latched = 0u;
    return val;
}

WASM_EXPORT void uhci_raise_status(WORD bits) {
    g_uhci.usb_sts = (WORD)((g_uhci.usb_sts | (bits & UHCI_STS_W1C_MASK)) & 0xFFFFu);
}

WASM_EXPORT DWORD uhci_advance_frame(void) {
    if (!uhci_is_running()) {
        return g_uhci.fr_num;
    }
    g_uhci.fr_num = (WORD)((g_uhci.fr_num + 1u) & UHCI_FRNUM_MASK);
    return g_uhci.fr_num;
}

/* ========================================================================
 * Register bank I/O (8/16/32-bit, offset relative to BAR4 base 0x00..0x1F)
 * ======================================================================== */

WASM_EXPORT WORD uhci_reg_read16(DWORD offset) {
    DWORD off = offset & 0x1Fu;
    switch (off) {
        case UHCI_REG_USBCMD:
            return g_uhci.usb_cmd;
        case UHCI_REG_USBSTS:
            return g_uhci.usb_sts;
        case UHCI_REG_USBINTR:
            return g_uhci.usb_intr;
        case UHCI_REG_FRNUM:
            return (WORD)(g_uhci.fr_num & UHCI_FRNUM_MASK);
        case UHCI_REG_FRBASEADD:
            return (WORD)(g_uhci.fr_base_add & 0xFFFFu);
        case UHCI_REG_FRBASEADD + 2u:
            return (WORD)((g_uhci.fr_base_add >> 16) & 0xFFFFu);
        case UHCI_REG_SOFMOD:
            return (WORD)g_uhci.sof_mod;
        case UHCI_REG_PORTSC1:
            return (WORD)(g_uhci.port_sc[0] | UHCI_PORT_ALWAYS_ONE);
        case UHCI_REG_PORTSC2:
            return (WORD)(g_uhci.port_sc[1] | UHCI_PORT_ALWAYS_ONE);
        default:
            return 0xFFFFu;
    }
}

WASM_EXPORT void uhci_reg_write16(DWORD offset, WORD value) {
    DWORD off = offset & 0x1Fu;
    WORD v = value;
    switch (off) {
        case UHCI_REG_USBCMD: {
            if ((v & UHCI_CMD_HCRESET) != 0u) {
                uhci_reset();
                return;
            }
            if ((v & UHCI_CMD_GRESET) != 0u) {
                g_uhci.global_reset_latched = 1u;
                g_uhci.port_sc[0] = (WORD)(build_idle_portsc(0u) |
                    (g_uhci.port_attached[0] ? UHCI_PORT_CSC : 0u));
                g_uhci.port_sc[1] = (WORD)(build_idle_portsc(1u) |
                    (g_uhci.port_attached[1] ? UHCI_PORT_CSC : 0u));
            }
            g_uhci.usb_cmd = (WORD)(v & ~(WORD)UHCI_CMD_HCRESET);
            if ((g_uhci.usb_cmd & UHCI_CMD_RS) != 0u &&
                (g_uhci.usb_cmd & UHCI_CMD_EGSM) == 0u) {
                g_uhci.usb_sts = (WORD)(g_uhci.usb_sts & ~(WORD)UHCI_STS_HCHALTED);
            } else {
                g_uhci.usb_sts = (WORD)(g_uhci.usb_sts | UHCI_STS_HCHALTED);
            }
            if ((g_uhci.usb_cmd & UHCI_CMD_FGR) != 0u) {
                g_uhci.usb_sts = (WORD)(g_uhci.usb_sts | UHCI_STS_RD);
            }
            break;
        }
        case UHCI_REG_USBSTS:
            /* Bits 0..4 are write-one-to-clear; HCHALTED (bit 5) is RO. */
            g_uhci.usb_sts = (WORD)(g_uhci.usb_sts & ~(v & UHCI_STS_W1C_MASK));
            break;
        case UHCI_REG_USBINTR:
            g_uhci.usb_intr = (WORD)(v & UHCI_INTR_MASK);
            break;
        case UHCI_REG_FRNUM:
            g_uhci.fr_num = (WORD)(v & UHCI_FRNUM_MASK);
            break;
        case UHCI_REG_FRBASEADD:
            g_uhci.fr_base_add = (g_uhci.fr_base_add & 0xFFFF0000u) | ((DWORD)v & 0xF000u);
            break;
        case UHCI_REG_FRBASEADD + 2u:
            g_uhci.fr_base_add = (g_uhci.fr_base_add & 0x0000F000u) | ((DWORD)v << 16);
            break;
        case UHCI_REG_SOFMOD:
            g_uhci.sof_mod = (BYTE)(v & 0xFFu);
            break;
        case UHCI_REG_PORTSC1:
            g_uhci.port_sc[0] = apply_port_write(0u, g_uhci.port_sc[0], v);
            break;
        case UHCI_REG_PORTSC2:
            g_uhci.port_sc[1] = apply_port_write(1u, g_uhci.port_sc[1], v);
            break;
        default:
            break;
    }
}

WASM_EXPORT BYTE uhci_reg_read8(DWORD offset) {
    DWORD off = offset & 0x1Fu;
    if (off == UHCI_REG_SOFMOD) {
        return g_uhci.sof_mod;
    }
    WORD w = uhci_reg_read16(off & ~1u);
    return (off & 1u) == 0u ? (BYTE)(w & 0xFFu) : (BYTE)((w >> 8) & 0xFFu);
}

WASM_EXPORT void uhci_reg_write8(DWORD offset, BYTE value) {
    DWORD off = offset & 0x1Fu;
    if (off == UHCI_REG_SOFMOD) {
        g_uhci.sof_mod = value;
        return;
    }
    DWORD aligned = off & ~1u;
    WORD cur = uhci_reg_read16(aligned);
    WORD next = (off & 1u) == 0u
        ? (WORD)((cur & 0xFF00u) | (WORD)value)
        : (WORD)((cur & 0x00FFu) | ((WORD)value << 8));
    uhci_reg_write16(aligned, next);
}

WASM_EXPORT DWORD uhci_reg_read32(DWORD offset) {
    DWORD off = offset & 0x1Fu;
    if (off == UHCI_REG_FRBASEADD) {
        return g_uhci.fr_base_add;
    }
    DWORD lo = (DWORD)uhci_reg_read16(off);
    DWORD hi = (DWORD)uhci_reg_read16((off + 2u) & 0x1Fu);
    return lo | (hi << 16);
}

WASM_EXPORT void uhci_reg_write32(DWORD offset, DWORD value) {
    DWORD off = offset & 0x1Fu;
    if (off == UHCI_REG_FRBASEADD) {
        g_uhci.fr_base_add = value & 0xFFFFF000u;
        return;
    }
    uhci_reg_write16(off, (WORD)(value & 0xFFFFu));
    uhci_reg_write16((off + 2u) & 0x1Fu, (WORD)((value >> 16) & 0xFFFFu));
}

/* Direct register accessors. */
WASM_EXPORT WORD uhci_get_cmd(void) { return g_uhci.usb_cmd; }
WASM_EXPORT WORD uhci_get_sts(void) { return g_uhci.usb_sts; }
WASM_EXPORT WORD uhci_get_intr(void) { return g_uhci.usb_intr; }
WASM_EXPORT WORD uhci_get_frnum(void) { return (WORD)(g_uhci.fr_num & UHCI_FRNUM_MASK); }
WASM_EXPORT DWORD uhci_get_frbaseadd(void) { return g_uhci.fr_base_add; }
WASM_EXPORT BYTE uhci_get_sofmod(void) { return g_uhci.sof_mod; }
WASM_EXPORT WORD uhci_get_portsc(DWORD port_index) {
    if (port_index >= 2u) {
        return 0xFFFFu;
    }
    return (WORD)(g_uhci.port_sc[port_index] | UHCI_PORT_ALWAYS_ONE);
}

/* ========================================================================
 * Frame List 32-bit pointer encode/decode
 * ======================================================================== */

WASM_EXPORT DWORD uhci_fl_encode(DWORD addr, DWORD is_qh, DWORD terminate) {
    DWORD ptr = addr & UHCI_LINK_ADDR_MASK;
    if (is_qh != 0u) {
        ptr |= UHCI_LINK_Q;
    }
    if (terminate != 0u) {
        ptr |= UHCI_LINK_T;
    }
    return ptr;
}

WASM_EXPORT DWORD uhci_td_link_encode(DWORD addr, DWORD is_qh, DWORD depth_first, DWORD terminate) {
    DWORD ptr = uhci_fl_encode(addr, is_qh, terminate);
    if (depth_first != 0u) {
        ptr |= UHCI_LINK_VF;
    }
    return ptr;
}

WASM_EXPORT DWORD uhci_fl_decode_addr(DWORD ptr) {
    return ptr & UHCI_LINK_ADDR_MASK;
}

WASM_EXPORT DWORD uhci_fl_is_terminate(DWORD ptr) {
    return (ptr & UHCI_LINK_T) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_fl_is_qh(DWORD ptr) {
    return (ptr & UHCI_LINK_Q) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_fl_is_vf(DWORD ptr) {
    return (ptr & UHCI_LINK_VF) != 0u ? 1u : 0u;
}

/* ========================================================================
 * 16-byte Transfer Descriptor (TD) codec
 * ======================================================================== */

WASM_EXPORT DWORD uhci_td_actlen_encode(DWORD len_bytes) {
    if (len_bytes == 0u) {
        return 0x7FFu;
    }
    if (len_bytes > 0x500u) {
        len_bytes = 0x500u;
    }
    return (len_bytes - 1u) & UHCI_TD_CTRL_ACTLEN_MASK;
}

WASM_EXPORT DWORD uhci_td_actlen_decode(DWORD ctrl_status) {
    DWORD raw = ctrl_status & UHCI_TD_CTRL_ACTLEN_MASK;
    if (raw == 0x7FFu) {
        return 0u;
    }
    return raw + 1u;
}

WASM_EXPORT DWORD uhci_td_ctrl_make(
    DWORD act_len_bytes,
    DWORD status_bits,
    DWORD ioc,
    DWORD iso,
    DWORD ls,
    DWORD cerr,
    DWORD spd
) {
    DWORD ctrl = uhci_td_actlen_encode(act_len_bytes);
    ctrl |= (status_bits & 0xFFu) << 16;
    if (ioc != 0u) {
        ctrl |= UHCI_TD_CTRL_IOC;
    }
    if (iso != 0u) {
        ctrl |= UHCI_TD_CTRL_ISO;
    }
    if (ls != 0u) {
        ctrl |= UHCI_TD_CTRL_LS;
    }
    ctrl |= (cerr & 0x3u) << UHCI_TD_CTRL_CERR_SHIFT;
    if (spd != 0u) {
        ctrl |= UHCI_TD_CTRL_SPD;
    }
    return ctrl;
}

WASM_EXPORT DWORD uhci_td_ctrl_status(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_STATUS_MASK) >> 16;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_active(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_ACTIVE) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_stalled(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_STALLED) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_nak(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_NAK) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_crc_timeout(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_CRC_TIMEOUT) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_ioc(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_IOC) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_iso(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_ISO) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_ls(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_LS) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_cerr(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_CERR_MASK) >> UHCI_TD_CTRL_CERR_SHIFT;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_spd(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_SPD) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_td_ctrl_complete(DWORD ctrl, DWORD act_len_bytes, DWORD err_bits) {
    DWORD next = ctrl & ~(UHCI_TD_CTRL_ACTIVE | UHCI_TD_CTRL_NAK | UHCI_TD_CTRL_ACTLEN_MASK);
    next |= uhci_td_actlen_encode(act_len_bytes);
    next |= (err_bits & UHCI_TD_CTRL_FATAL_MASK);
    return next;
}

WASM_EXPORT DWORD uhci_td_maxlen_encode(DWORD len_bytes) {
    if (len_bytes == 0u) {
        return 0x7FFu;
    }
    if (len_bytes > 0x500u) {
        len_bytes = 0x500u;
    }
    return (len_bytes - 1u) & 0x7FFu;
}

WASM_EXPORT DWORD uhci_td_maxlen_decode(DWORD token) {
    DWORD raw = (token & UHCI_TD_TOKEN_MAXLEN_MASK) >> UHCI_TD_TOKEN_MAXLEN_SHIFT;
    if (raw == 0x7FFu) {
        return 0u;
    }
    return raw + 1u;
}

WASM_EXPORT DWORD uhci_td_token_make(
    DWORD pid,
    DWORD dev_addr,
    DWORD endpt,
    DWORD toggle,
    DWORD max_len_bytes
) {
    DWORD tok = pid & UHCI_TD_TOKEN_PID_MASK;
    tok |= (dev_addr & 0x7Fu) << UHCI_TD_TOKEN_DEVADDR_SHIFT;
    tok |= (endpt & 0x0Fu) << UHCI_TD_TOKEN_ENDPT_SHIFT;
    tok |= (toggle & 0x01u) << UHCI_TD_TOKEN_TOGGLE_SHIFT;
    tok |= uhci_td_maxlen_encode(max_len_bytes) << UHCI_TD_TOKEN_MAXLEN_SHIFT;
    return tok;
}

WASM_EXPORT DWORD uhci_td_token_pid(DWORD token) {
    return token & UHCI_TD_TOKEN_PID_MASK;
}

WASM_EXPORT DWORD uhci_td_token_devaddr(DWORD token) {
    return (token & UHCI_TD_TOKEN_DEVADDR_MASK) >> UHCI_TD_TOKEN_DEVADDR_SHIFT;
}

WASM_EXPORT DWORD uhci_td_token_endpt(DWORD token) {
    return (token & UHCI_TD_TOKEN_ENDPT_MASK) >> UHCI_TD_TOKEN_ENDPT_SHIFT;
}

WASM_EXPORT DWORD uhci_td_token_toggle(DWORD token) {
    return (token & UHCI_TD_TOKEN_TOGGLE_MASK) >> UHCI_TD_TOKEN_TOGGLE_SHIFT;
}

WASM_EXPORT DWORD uhci_td_ctrl_is_short_packet(DWORD ctrl, DWORD token, DWORD act_len_bytes) {
    DWORD pid = uhci_td_token_pid(token);
    DWORD max_len = uhci_td_maxlen_decode(token);
    return (pid == USB_PID_IN && act_len_bytes < max_len &&
            (ctrl & UHCI_TD_CTRL_SPD) != 0u) ? 1u : 0u;
}

WASM_EXPORT void uhci_td_encode(
    BYTE *out,
    DWORD link_ptr,
    DWORD ctrl_status,
    DWORD token,
    DWORD buf_ptr
) {
    if (out == NULL) {
        return;
    }
    write_le32(out + 0u, link_ptr);
    write_le32(out + 4u, ctrl_status);
    write_le32(out + 8u, token);
    write_le32(out + 12u, buf_ptr);
}

WASM_EXPORT DWORD uhci_td_read_link(const BYTE *td) {
    return td != NULL ? read_le32(td + 0u) : UHCI_LINK_T;
}

WASM_EXPORT DWORD uhci_td_read_ctrl(const BYTE *td) {
    return td != NULL ? read_le32(td + 4u) : 0u;
}

WASM_EXPORT DWORD uhci_td_read_token(const BYTE *td) {
    return td != NULL ? read_le32(td + 8u) : 0u;
}

WASM_EXPORT DWORD uhci_td_read_buf(const BYTE *td) {
    return td != NULL ? read_le32(td + 12u) : 0u;
}

WASM_EXPORT void uhci_td_write_link(BYTE *td, DWORD link_ptr) {
    if (td != NULL) {
        write_le32(td + 0u, link_ptr);
    }
}

WASM_EXPORT void uhci_td_write_ctrl(BYTE *td, DWORD ctrl_status) {
    if (td != NULL) {
        write_le32(td + 4u, ctrl_status);
    }
}

/* ========================================================================
 * 8-byte Queue Head (QH) codec
 * ======================================================================== */

WASM_EXPORT void uhci_qh_encode(BYTE *out, DWORD head_link, DWORD elem_link) {
    if (out == NULL) {
        return;
    }
    write_le32(out + 0u, head_link);
    write_le32(out + 4u, elem_link);
}

WASM_EXPORT DWORD uhci_qh_read_head(const BYTE *qh) {
    return qh != NULL ? read_le32(qh + 0u) : UHCI_LINK_T;
}

WASM_EXPORT DWORD uhci_qh_read_elem(const BYTE *qh) {
    return qh != NULL ? read_le32(qh + 4u) : UHCI_LINK_T;
}

WASM_EXPORT void uhci_qh_write_head(BYTE *qh, DWORD head_link) {
    if (qh != NULL) {
        write_le32(qh + 0u, head_link);
    }
}

WASM_EXPORT void uhci_qh_write_elem(BYTE *qh, DWORD elem_link) {
    if (qh != NULL) {
        write_le32(qh + 4u, elem_link);
    }
}

/* ========================================================================
 * PID & status helpers
 * ======================================================================== */

WASM_EXPORT DWORD uhci_pid_is_setup(DWORD pid) {
    return (pid & 0xFFu) == USB_PID_SETUP ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_pid_is_in(DWORD pid) {
    return (pid & 0xFFu) == USB_PID_IN ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_pid_is_out(DWORD pid) {
    return (pid & 0xFFu) == USB_PID_OUT ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_pid_is_valid(DWORD pid) {
    DWORD p = pid & 0xFFu;
    return (p == USB_PID_SETUP || p == USB_PID_IN || p == USB_PID_OUT) ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_pid_check_complement(BYTE pid_byte) {
    BYTE lo = pid_byte & 0x0Fu;
    BYTE hi = (BYTE)((pid_byte >> 4) & 0x0Fu);
    return (lo == (BYTE)((~hi) & 0x0Fu)) ? 1u : 0u;
}

WASM_EXPORT DWORD uhci_status_has_error(DWORD ctrl) {
    return (ctrl & UHCI_TD_CTRL_FATAL_MASK) != 0u ? 1u : 0u;
}

/* ========================================================================
 * Frame schedule walker
 * ======================================================================== */

INTERNAL DWORD ram_read32_safe(const BYTE *ram, DWORD ram_size, DWORD addr, DWORD *ok) {
    if (addr > ram_size || (ram_size - addr) < 4u) {
        *ok = 0u;
        return UHCI_LINK_T;
    }
    *ok = 1u;
    return read_le32(ram + addr);
}

WASM_EXPORT DWORD uhci_walk_frame_ex(
    const BYTE *ram,
    DWORD ram_size,
    DWORD frame_index,
    DWORD *out_td_addrs,
    DWORD max_out_tds,
    DWORD *out_qh_count,
    DWORD *out_active_td_count,
    DWORD *out_ioc_count
) {
    DWORD td_count = 0u;
    DWORD qh_count = 0u;
    DWORD active_count = 0u;
    DWORD ioc_count = 0u;

    if (out_qh_count != NULL) *out_qh_count = 0u;
    if (out_active_td_count != NULL) *out_active_td_count = 0u;
    if (out_ioc_count != NULL) *out_ioc_count = 0u;

    if (ram == NULL || g_uhci.fr_base_add == 0u) {
        return 0u;
    }

    DWORD slot = frame_index & (UHCI_FRAME_LIST_ENTRIES - 1u);
    DWORD ok = 0u;
    DWORD ptr = ram_read32_safe(ram, ram_size, g_uhci.fr_base_add + slot * 4u, &ok);
    if (!ok) {
        return 0u;
    }

    DWORD steps = 0u;
    while ((ptr & UHCI_LINK_T) == 0u && steps < UHCI_MAX_WALK_STEPS) {
        steps++;
        DWORD addr = ptr & UHCI_LINK_ADDR_MASK;
        if ((ptr & UHCI_LINK_Q) != 0u) {
            /* Queue Head (QH): read horizontal head link and vertical element link. */
            if (addr > ram_size || (ram_size - addr) < UHCI_QH_SIZE) {
                break;
            }
            qh_count++;
            DWORD horiz_link = read_le32(ram + addr);
            DWORD elem_ptr = read_le32(ram + addr + 4u);
            DWORD qh_steps = 0u;

            while ((elem_ptr & UHCI_LINK_T) == 0u && qh_steps < UHCI_MAX_QH_STEPS) {
                qh_steps++;
                DWORD eaddr = elem_ptr & UHCI_LINK_ADDR_MASK;
                if ((elem_ptr & UHCI_LINK_Q) != 0u) {
                    /* Nested QH. */
                    if (eaddr > ram_size || (ram_size - eaddr) < UHCI_QH_SIZE) {
                        break;
                    }
                    qh_count++;
                    elem_ptr = read_le32(ram + eaddr + 4u);
                    continue;
                }
                if (eaddr > ram_size || (ram_size - eaddr) < UHCI_TD_SIZE) {
                    break;
                }
                DWORD next_link = read_le32(ram + eaddr);
                DWORD ctrl = read_le32(ram + eaddr + 4u);
                if (out_td_addrs != NULL && td_count < max_out_tds) {
                    out_td_addrs[td_count] = eaddr;
                }
                td_count++;
                if ((ctrl & UHCI_TD_CTRL_ACTIVE) != 0u) {
                    active_count++;
                }
                if ((ctrl & UHCI_TD_CTRL_IOC) != 0u) {
                    ioc_count++;
                }
                elem_ptr = next_link;
            }
            ptr = horiz_link;
        } else {
            /* Direct Transfer Descriptor (TD). */
            if (addr > ram_size || (ram_size - addr) < UHCI_TD_SIZE) {
                break;
            }
            DWORD next_link = read_le32(ram + addr);
            DWORD ctrl = read_le32(ram + addr + 4u);
            if (out_td_addrs != NULL && td_count < max_out_tds) {
                out_td_addrs[td_count] = addr;
            }
            td_count++;
            if ((ctrl & UHCI_TD_CTRL_ACTIVE) != 0u) {
                active_count++;
            }
            if ((ctrl & UHCI_TD_CTRL_IOC) != 0u) {
                ioc_count++;
            }
            ptr = next_link;
        }
    }

    if (out_qh_count != NULL) *out_qh_count = qh_count;
    if (out_active_td_count != NULL) *out_active_td_count = active_count;
    if (out_ioc_count != NULL) *out_ioc_count = ioc_count;
    return td_count;
}

WASM_EXPORT DWORD uhci_walk_frame(
    const BYTE *ram,
    DWORD ram_size,
    DWORD *out_td_addrs,
    DWORD max_out_tds
) {
    if (!uhci_is_running() || g_uhci.fr_base_add == 0u || ram == NULL) {
        return 0u;
    }
    DWORD visited = uhci_walk_frame_ex(
        ram, ram_size, g_uhci.fr_num, out_td_addrs, max_out_tds, NULL, NULL, NULL
    );
    g_uhci.fr_num = (WORD)((g_uhci.fr_num + 1u) & UHCI_FRNUM_MASK);
    return visited;
}

/* ========================================================================
 * Deterministic binary state save/restore
 * ======================================================================== */

WASM_EXPORT DWORD uhci_state_size(void) {
    return UHCI_STATE_SIZE;
}

WASM_EXPORT DWORD uhci_state_save(BYTE *out, DWORD max_len) {
    if (out == NULL || max_len < UHCI_STATE_SIZE) {
        return 0u;
    }
    write_le32(out + 0u, UHCI_STATE_MAGIC);
    write_le32(out + 4u, UHCI_MODULE_VERSION);
    write_le32(out + 8u, (DWORD)g_uhci.usb_cmd | ((DWORD)g_uhci.usb_sts << 16));
    write_le32(out + 12u, (DWORD)g_uhci.usb_intr | ((DWORD)g_uhci.fr_num << 16));
    write_le32(out + 16u, g_uhci.fr_base_add);
    write_le32(out + 20u, (DWORD)g_uhci.port_sc[0] | ((DWORD)g_uhci.port_sc[1] << 16));
    out[24] = g_uhci.sof_mod;
    out[25] = g_uhci.port_attached[0];
    out[26] = g_uhci.port_attached[1];
    out[27] = g_uhci.port_low_speed[0];
    out[28] = g_uhci.port_low_speed[1];
    out[29] = g_uhci.port_reset_edge[0];
    out[30] = g_uhci.port_reset_edge[1];
    out[31] = g_uhci.global_reset_latched;
    write_le32(out + 32u, 0u);
    write_le32(out + 36u, 0u);
    return UHCI_STATE_SIZE;
}

WASM_EXPORT DWORD uhci_state_load(const BYTE *in, DWORD len) {
    if (in == NULL || len < UHCI_STATE_SIZE) {
        return 0u;
    }
    if (read_le32(in + 0u) != UHCI_STATE_MAGIC ||
        read_le32(in + 4u) != UHCI_MODULE_VERSION) {
        return 0u;
    }
    DWORD w0 = read_le32(in + 8u);
    DWORD w1 = read_le32(in + 12u);
    DWORD w2 = read_le32(in + 20u);
    g_uhci.usb_cmd = (WORD)(w0 & 0xFFFFu);
    g_uhci.usb_sts = (WORD)((w0 >> 16) & 0xFFFFu);
    g_uhci.usb_intr = (WORD)(w1 & UHCI_INTR_MASK);
    g_uhci.fr_num = (WORD)((w1 >> 16) & UHCI_FRNUM_MASK);
    g_uhci.fr_base_add = read_le32(in + 16u) & 0xFFFFF000u;
    g_uhci.port_sc[0] = (WORD)((w2 & 0xFFFFu) | UHCI_PORT_ALWAYS_ONE);
    g_uhci.port_sc[1] = (WORD)(((w2 >> 16) & 0xFFFFu) | UHCI_PORT_ALWAYS_ONE);
    g_uhci.sof_mod = in[24];
    g_uhci.port_attached[0] = in[25] ? 1u : 0u;
    g_uhci.port_attached[1] = in[26] ? 1u : 0u;
    g_uhci.port_low_speed[0] = in[27] ? 1u : 0u;
    g_uhci.port_low_speed[1] = in[28] ? 1u : 0u;
    g_uhci.port_reset_edge[0] = in[29] ? 1u : 0u;
    g_uhci.port_reset_edge[1] = in[30] ? 1u : 0u;
    g_uhci.global_reset_latched = in[31] ? 1u : 0u;
    return 1u;
}
