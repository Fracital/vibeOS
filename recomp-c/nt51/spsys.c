/*
 * NT 5.1 (Windows XP SP1) SoftPC System Hardware core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/system/ica.c and base/inc/ica.h:
 *       Dual 8259A PIC (ICA_MASTER = 0, ICA_SLAVE = 1) state machine:
 *       ica_irr, ica_isr, ica_imr, ica_ssr, ica_base, ica_hipri, ica_mode,
 *       ica_count[8], ica_int_line, ica_cpu_int, sequence[2] (-1/0/2/3/4).
 *       Mode flags: ICA_IC4 (0x0001), ICA_SINGL (0x0002), ICA_ADI (0x0004),
 *       ICA_LTIM (0x0008), ICA_MPM (0x0010), ICA_AEOI (0x0020),
 *       ICA_MS (0x0040), ICA_BUF (0x0080), ICA_SFNM (0x0100),
 *       ICA_SMM (0x0200), ICA_RAEOI (0x0400), ICA_RIS (0x0800),
 *       ICA_POLL (0x1000).
 *       OCW3 commands: ICA_SMM_CMD (0x40), ICA_POLL_CMD (0x04),
 *       ICA_RR_CMD (0x02).
 *       ICA_BASE_MASK (0xF8), ICA_INTACK_REJECT (-1 -> 0xFFFFFFFFu).
 *       ica_scan_irr(), ica_accept(), ica_eoi(), ica_interrupt_cpu(),
 *       SWPIC_inb(), SWPIC_outb(), SWPIC_hw_interrupt(), SWPIC_clear_int(),
 *       ica_hw_interrupt_cancel(), ica_intack().
 *   - base/mvdm/softpc.new/base/system/cmos.c and base/inc/cmos.h:
 *       MC146818 CMOS RAM (extended to 128 bytes for PC/AT+ compatibility)
 *       and RTC registers 0x00..0x0D:
 *       CMOS_SECONDS (0x00), CMOS_SEC_ALARM (0x01), CMOS_MINUTES (0x02),
 *       CMOS_MIN_ALARM (0x03), CMOS_HOURS (0x04), CMOS_HR_ALARM (0x05),
 *       CMOS_DAY_WEEK (0x06), CMOS_DAY_MONTH (0x07), CMOS_MONTH (0x08),
 *       CMOS_YEAR (0x09), CMOS_REG_A (0x0A), CMOS_REG_B (0x0B),
 *       CMOS_REG_C (0x0C), CMOS_REG_D (0x0D).
 *       Reg A: UIP (0x80), DV1 (0x20), RS2 (0x04), RS1 (0x02),
 *         REG_A_INIT (0x26).
 *       Reg B: SET (0x80), PIE (0x40), AIE (0x20), UIE (0x10), SQWE (0x08),
 *         DM (0x04), _24_HR (0x02), DSE (0x01), REG_B_INIT (0x02).
 *       Reg C: C_IRQF (0x80), C_PF (0x40), C_AF (0x20), C_UF (0x10),
 *         C_CLEAR (0x00).
 *       Reg D: VRT (0x80), REG_D_INIT (0x80).
 *       Checksum: big-endian sum of bytes 0x10..0x2D stored at
 *         CMOS_CKSUM_HI (0x2E) and CMOS_CKSUM_LO (0x2F).
 *       BCD/binary (yes_bin2bcd/no_bin2bcd, yes_bcd2bin/no_bcd2bin) and
 *       12/24-hour conversions (yes_24to12/no_24to12, yes_12to24/no_12to24).
 *       Periodic interrupt rate table pirUsec[16] from cmos_outb().
 *   - base/mvdm/softpc.new/base/system/at_dma.c and base/inc/dma.h:
 *       Dual 8237A-5 DMA controllers (channels 0..3 and 4..7):
 *       DMA_DEMAND_MODE (0), DMA_SINGLE_MODE (1), DMA_BLOCK_MODE (2),
 *       DMA_CASCADE_MODE (3).
 *       DMA_VERIFY_TRANSFER (0), DMA_WRITE_TRANSFER (1),
 *       DMA_READ_TRANSFER (2), DMA_ILLEGAL_TRANSFER (3).
 *       Channel 4 is DMA_CASCADE_CHANNEL.
 *       LS612 page register mapping: ch 0..3 A16..A23 from D0..D7,
 *       ch 5..7 A17..A23 from D1..D7 (A0 = 0, controller addr -> A1..A16).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static state buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* =========================================================================
 * Dual 8259A PIC (ICA master/slave) - ica.c / ica.h
 * ========================================================================= */

#define ICA_MASTER          0u
#define ICA_SLAVE           1u
#define ICA_NUM_ADAPTERS    2u
#define ICA_LINES           8u

#define ICA0_PORT_0         0x20u
#define ICA0_PORT_1         0x21u
#define ICA1_PORT_0         0xA0u
#define ICA1_PORT_1         0xA1u

#define ICA_BASE_MASK       0xF8u
#define ICA_INTACK_REJECT   0xFFFFFFFFu

/* Mode bits from ica.c */
#define ICA_IC4             0x0001u
#define ICA_SINGL           0x0002u
#define ICA_ADI             0x0004u
#define ICA_LTIM            0x0008u
#define ICA_ICW1_MASK       0x000Fu

#define ICA_MPM             0x0010u
#define ICA_AEOI            0x0020u
#define ICA_MS              0x0040u
#define ICA_BUF             0x0080u
#define ICA_SFNM            0x0100u
#define ICA_ICW4_MASK       0x01F0u

#define ICA_SMM             0x0200u
#define ICA_RAEOI           0x0400u
#define ICA_RIS             0x0800u
#define ICA_POLL            0x1000u

/* OCW3 command bits from SWPIC_outb() */
#define ICA_SMM_CMD         0x40u
#define ICA_POLL_CMD        0x04u
#define ICA_RR_CMD          0x02u

/* Sequence states matching ica.c: -1 = uninit, 0 = ready, 2/3/4 = ICW2..4 */
#define ICA_SEQ_UNINIT      0xFFu
#define ICA_SEQ_READY       0u
#define ICA_SEQ_ICW2        2u
#define ICA_SEQ_ICW3        3u
#define ICA_SEQ_ICW4        4u

typedef struct {
    uint8_t  master;
    uint8_t  irr;
    uint8_t  isr;
    uint8_t  imr;
    uint8_t  ssr;
    uint8_t  hipri;
    uint8_t  sequence;
    uint8_t  cpu_int;
    uint16_t base;
    uint16_t mode;
    uint32_t int_line;
    int32_t  count[ICA_LINES];
} IcaAdapterState;

static IcaAdapterState g_ica[ICA_NUM_ADAPTERS];
static uint32_t g_ica_cpu_hw_int;

static void spsys_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void ica_reset_one(uint32_t adapter, uint8_t is_master) {
    IcaAdapterState *asp = &g_ica[adapter];
    spsys_zero_bytes((uint8_t *)asp, (uint32_t)sizeof(IcaAdapterState));
    asp->master = is_master;
    asp->sequence = ICA_SEQ_UNINIT;
}

static uint32_t ica_adapter_for_port(uint32_t port) {
    if (port >= ICA0_PORT_0 && port <= 0x3Fu) {
        return ICA_MASTER;
    }
    return ICA_SLAVE;
}

static uint32_t ica_port0(uint32_t adapter) {
    return adapter ? ICA1_PORT_0 : ICA0_PORT_0;
}

static uint8_t ica_scan_irr_internal(uint32_t adapter) {
    IcaAdapterState *asp = &g_ica[adapter];
    uint8_t irr_and_not_imr = (uint8_t)(asp->irr & (uint8_t)(~asp->imr));
    uint8_t active_isr;
    uint32_t i;

    if (asp->mode & (ICA_SMM | ICA_SFNM)) {
        active_isr = 0u;
    } else {
        active_isr = asp->isr;
    }

    if (irr_and_not_imr == 0u) {
        return 7u;
    }

    for (i = 0u; i < ICA_LINES; i++) {
        uint32_t j = (uint32_t)(asp->hipri + i) & 7u;
        uint8_t bit = (uint8_t)(1u << j);
        if (active_isr & bit) {
            return 7u;
        }
        if (irr_and_not_imr & bit) {
            return (uint8_t)(0x80u | j);
        }
    }
    return 7u;
}

static void ica_interrupt_cpu_internal(uint32_t adapter, uint32_t line);
static void ica_hw_interrupt_internal(uint32_t adapter, uint32_t line_no, uint32_t call_count);
static void ica_clear_int_internal(uint32_t adapter, uint32_t line_no);

static void ica_eoi_internal(uint32_t adapter, int32_t *line, uint8_t rotate) {
    IcaAdapterState *asp = &g_ica[adapter];
    uint32_t i;
    uint8_t scan;

    if (*line == -1) {
        for (i = 0u; i < ICA_LINES; i++) {
            uint32_t j = (uint32_t)(asp->hipri + i) & 7u;
            uint8_t bit = (uint8_t)(1u << j);
            if (asp->isr & bit) {
                asp->isr = (uint8_t)(asp->isr & (uint8_t)(~bit));
                *line = (int32_t)j;
                break;
            }
        }
    } else {
        uint32_t idx = (uint32_t)(*line) & 7u;
        uint8_t bit = (uint8_t)(1u << idx);
        asp->isr = (uint8_t)(asp->isr & (uint8_t)(~bit));
    }

    if (rotate && *line >= 0) {
        asp->hipri = (uint8_t)(((uint32_t)(*line) + 1u) & 7u);
    }

    scan = ica_scan_irr_internal(adapter);
    if (scan & 0x80u) {
        ica_interrupt_cpu_internal(adapter, (uint32_t)(scan & 7u));
    }
}

static uint32_t ica_accept_internal(uint32_t adapter) {
    IcaAdapterState *asp = &g_ica[adapter];
    uint8_t scan;
    uint32_t line1;
    uint8_t bit;

    asp->cpu_int = 0u;

    scan = ica_scan_irr_internal(adapter);
    if ((scan & 0x80u) == 0u) {
        return ICA_INTACK_REJECT;
    }

    line1 = (uint32_t)(scan & 7u);
    bit = (uint8_t)(1u << line1);
    asp->isr = (uint8_t)(asp->isr | bit);

    asp->count[line1] -= 1;
    if (asp->count[line1] <= 0) {
        asp->irr = (uint8_t)(asp->irr & (uint8_t)(~bit));
        asp->count[line1] = 0;
    }

    if (asp->mode & ICA_AEOI) {
        int32_t line2 = -1;
        uint8_t rot = (uint8_t)((asp->mode & ICA_RAEOI) == ICA_RAEOI ? 1u : 0u);
        ica_eoi_internal(adapter, &line2, rot);
    }

    return line1;
}

static void ica_interrupt_cpu_internal(uint32_t adapter, uint32_t line) {
    IcaAdapterState *asp = &g_ica[adapter];

    if (asp->cpu_int) {
        asp->int_line = line & 7u;
        return;
    }

    asp->int_line = line & 7u;
    asp->cpu_int = 1u;

    if (asp->master) {
        g_ica_cpu_hw_int = 1u;
    } else {
        uint32_t cascade_line = (uint32_t)(asp->ssr & 7u);
        ica_hw_interrupt_internal(ICA_MASTER, cascade_line, 1u);
    }
}

static void ica_hw_interrupt_internal(uint32_t adapter, uint32_t line_no, uint32_t call_count) {
    IcaAdapterState *asp;
    uint8_t bit;
    uint8_t scan;

    if (adapter >= ICA_NUM_ADAPTERS) {
        return;
    }
    line_no &= 7u;
    if (call_count == 0u) {
        call_count = 1u;
    }

    asp = &g_ica[adapter];
    bit = (uint8_t)(1u << line_no);
    asp->irr = (uint8_t)(asp->irr | bit);
    asp->count[line_no] += (int32_t)call_count;

    scan = ica_scan_irr_internal(adapter);
    if (scan & 0x80u) {
        ica_interrupt_cpu_internal(adapter, (uint32_t)(scan & 7u));
    }
}

static void ica_clear_int_internal(uint32_t adapter, uint32_t line_no) {
    IcaAdapterState *asp;
    uint8_t bit;

    if (adapter >= ICA_NUM_ADAPTERS) {
        return;
    }
    line_no &= 7u;
    asp = &g_ica[adapter];
    bit = (uint8_t)(1u << line_no);

    asp->count[line_no] -= 1;
    if (asp->count[line_no] <= 0) {
        asp->irr = (uint8_t)(asp->irr & (uint8_t)(~bit));
        asp->count[line_no] = 0;
        if (!asp->master && ica_scan_irr_internal(adapter) == 7u) {
            asp->cpu_int = 0u;
            ica_clear_int_internal(ICA_MASTER, (uint32_t)(asp->ssr & 7u));
        } else if (asp->master && ica_scan_irr_internal(adapter) == 7u) {
            asp->cpu_int = 0u;
            g_ica_cpu_hw_int = 0u;
        }
    }
}

WASM_EXPORT void ica_reset(void) {
    g_ica_cpu_hw_int = 0u;
    ica_reset_one(ICA_MASTER, 1u);
    ica_reset_one(ICA_SLAVE, 0u);
}

WASM_EXPORT uint8_t ica_scan_irr(uint32_t adapter) {
    if (adapter >= ICA_NUM_ADAPTERS) {
        return 7u;
    }
    return ica_scan_irr_internal(adapter);
}

WASM_EXPORT uint8_t ica_inb(uint32_t port) {
    uint32_t adapter = ica_adapter_for_port(port);
    IcaAdapterState *asp = &g_ica[adapter];
    uint8_t val = 0u;

    if (asp->mode & ICA_POLL) {
        asp->mode = (uint16_t)(asp->mode & (uint16_t)(~ICA_POLL));
        val = ica_scan_irr_internal(adapter);
        if (val & 0x80u) {
            (void)ica_accept_internal(adapter);
            if (asp->master) {
                g_ica_cpu_hw_int = 0u;
            }
        }
        return val;
    }

    if (port == ica_port0(adapter)) {
        if (asp->mode & ICA_RIS) {
            val = asp->isr;
        } else {
            val = asp->irr;
        }
    } else {
        val = asp->imr;
    }
    return val;
}

WASM_EXPORT void ica_outb(uint32_t port, uint8_t value) {
    uint32_t adapter = ica_adapter_for_port(port);
    IcaAdapterState *asp = &g_ica[adapter];
    uint32_t i;
    uint8_t scan;
    int32_t line;

    if ((port & 0xFFFEu) != ica_port0(adapter)) {
        return;
    }

    /* ICW1: even port, bit 4 set */
    if ((port & 1u) == 0u && (value & 0x10u) != 0u) {
        asp->irr = 0u;
        asp->isr = 0u;
        asp->imr = 0u;
        asp->ssr = 0u;
        asp->base = 0u;
        asp->hipri = 0u;
        asp->mode = (uint16_t)(value & ICA_ICW1_MASK);
        for (i = 0u; i < ICA_LINES; i++) {
            asp->count[i] = 0;
        }
        asp->cpu_int = 0u;
        if (asp->master) {
            g_ica_cpu_hw_int = 0u;
        }
        asp->sequence = ICA_SEQ_ICW2;
        return;
    }

    switch (asp->sequence) {
    case ICA_SEQ_READY:
        if (port & 1u) {
            /* OCW1: write IMR */
            asp->imr = value;
            if (asp->cpu_int && (asp->imr & (uint8_t)(1u << (asp->int_line & 7u)))) {
                asp->cpu_int = 0u;
                if (asp->master) {
                    g_ica_cpu_hw_int = 0u;
                } else {
                    ica_clear_int_internal(ICA_MASTER, (uint32_t)(asp->ssr & 7u));
                }
            }
            if (!asp->cpu_int) {
                scan = ica_scan_irr_internal(adapter);
                if (scan & 0x80u) {
                    ica_interrupt_cpu_internal(adapter, (uint32_t)(scan & 7u));
                }
            }
        } else if ((value & 0x08u) == 0u) {
            /* OCW2 */
            switch ((value >> 5) & 0x07u) {
            case 0u: /* Clear rotate in auto EOI */
                asp->mode = (uint16_t)(asp->mode & (uint16_t)(~ICA_RAEOI));
                break;
            case 1u: /* Non-specific EOI */
                line = -1;
                ica_eoi_internal(adapter, &line, 0u);
                break;
            case 2u: /* NOP */
                break;
            case 3u: /* Specific EOI */
                line = (int32_t)(value & 0x07u);
                ica_eoi_internal(adapter, &line, 0u);
                break;
            case 4u: /* Set rotate in auto EOI */
                asp->mode = (uint16_t)(asp->mode | ICA_RAEOI);
                break;
            case 5u: /* Rotate on non-specific EOI */
                line = -1;
                ica_eoi_internal(adapter, &line, 1u);
                break;
            case 6u: /* Set priority */
                asp->hipri = (uint8_t)((value + 1u) & 0x07u);
                break;
            case 7u: /* Rotate on specific EOI */
                line = (int32_t)(value & 0x07u);
                ica_eoi_internal(adapter, &line, 1u);
                break;
            }
        } else {
            /* OCW3 */
            if (value & ICA_SMM_CMD) {
                asp->mode = (uint16_t)((asp->mode & (uint16_t)(~ICA_SMM)) |
                                       (((uint16_t)value << 4) & ICA_SMM));
            }
            if (value & ICA_POLL_CMD) {
                asp->mode = (uint16_t)(asp->mode | ICA_POLL);
            } else if (value & ICA_RR_CMD) {
                asp->mode = (uint16_t)((asp->mode & (uint16_t)(~ICA_RIS)) |
                                       (((uint16_t)value << 11) & ICA_RIS));
            }
        }
        break;

    case ICA_SEQ_ICW2:
        if (port & 1u) {
            asp->base = (uint16_t)(value & ICA_BASE_MASK);
            if ((asp->mode & ICA_SINGL) == 0u) {
                asp->sequence = ICA_SEQ_ICW3;
            } else if (asp->mode & ICA_IC4) {
                asp->sequence = ICA_SEQ_ICW4;
            } else {
                asp->sequence = ICA_SEQ_READY;
            }
        }
        break;

    case ICA_SEQ_ICW3:
        if (port & 1u) {
            asp->ssr = value;
            if (asp->mode & ICA_IC4) {
                asp->sequence = ICA_SEQ_ICW4;
            } else {
                asp->sequence = ICA_SEQ_READY;
            }
        }
        break;

    case ICA_SEQ_ICW4:
        if (port & 1u) {
            asp->mode = (uint16_t)((asp->mode & (uint16_t)(~ICA_ICW4_MASK)) |
                                   (((uint16_t)value << 4) & ICA_ICW4_MASK));
        }
        asp->sequence = ICA_SEQ_READY;
        break;

    default:
        break;
    }
}

WASM_EXPORT void ica_hw_interrupt(uint32_t adapter, uint32_t line_no, uint32_t call_count) {
    ica_hw_interrupt_internal(adapter, line_no, call_count);
}

WASM_EXPORT void ica_clear_int(uint32_t adapter, uint32_t line_no) {
    ica_clear_int_internal(adapter, line_no);
}

WASM_EXPORT void ica_hw_interrupt_cancel(uint32_t adapter, uint32_t line_no) {
    if (adapter >= ICA_NUM_ADAPTERS) {
        return;
    }
    g_ica[adapter].count[line_no & 7u] = 0;
    ica_clear_int_internal(adapter, line_no);
}

WASM_EXPORT void ica_raise_irq(uint32_t irq) {
    if (irq < 8u) {
        ica_hw_interrupt_internal(ICA_MASTER, irq, 1u);
    } else if (irq < 16u) {
        ica_hw_interrupt_internal(ICA_SLAVE, irq - 8u, 1u);
    }
}

WASM_EXPORT void ica_clear_irq(uint32_t irq) {
    if (irq < 8u) {
        ica_clear_int_internal(ICA_MASTER, irq);
    } else if (irq < 16u) {
        ica_clear_int_internal(ICA_SLAVE, irq - 8u);
    }
}

WASM_EXPORT uint32_t ica_intack(void) {
    uint32_t line = ica_accept_internal(ICA_MASTER);
    uint8_t bit;

    g_ica_cpu_hw_int = 0u;
    if (line == ICA_INTACK_REJECT) {
        return ICA_INTACK_REJECT;
    }

    bit = (uint8_t)(1u << (line & 7u));
    if (g_ica[ICA_MASTER].ssr & bit) {
        uint32_t sline = ica_accept_internal(ICA_SLAVE);
        if (sline == ICA_INTACK_REJECT) {
            g_ica[ICA_MASTER].isr = (uint8_t)(g_ica[ICA_MASTER].isr & (uint8_t)(~bit));
            return ICA_INTACK_REJECT;
        }
        return sline + (uint32_t)g_ica[ICA_SLAVE].base;
    }

    return line + (uint32_t)g_ica[ICA_MASTER].base;
}

WASM_EXPORT void ica_eoi(uint32_t adapter, uint32_t line_or_neg1, uint8_t rotate) {
    int32_t line;
    if (adapter >= ICA_NUM_ADAPTERS) {
        return;
    }
    line = (line_or_neg1 == 0xFFFFFFFFu) ? -1 : (int32_t)(line_or_neg1 & 7u);
    ica_eoi_internal(adapter, &line, rotate ? 1u : 0u);
}

WASM_EXPORT uint8_t ica_get_irr(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? g_ica[adapter].irr : 0u;
}

WASM_EXPORT uint8_t ica_get_isr(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? g_ica[adapter].isr : 0u;
}

WASM_EXPORT uint8_t ica_get_imr(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? g_ica[adapter].imr : 0u;
}

WASM_EXPORT uint8_t ica_get_base(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? (uint8_t)(g_ica[adapter].base & 0xFFu) : 0u;
}

WASM_EXPORT uint8_t ica_get_ssr(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? g_ica[adapter].ssr : 0u;
}

WASM_EXPORT uint8_t ica_get_hipri(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? g_ica[adapter].hipri : 0u;
}

WASM_EXPORT uint32_t ica_get_mode(uint32_t adapter) {
    return (adapter < ICA_NUM_ADAPTERS) ? (uint32_t)g_ica[adapter].mode : 0u;
}

WASM_EXPORT uint8_t ica_get_cpu_hw_int(void) {
    return g_ica_cpu_hw_int ? 1u : 0u;
}

/* =========================================================================
 * MC146818 CMOS RAM (128B) & RTC registers - cmos.c / cmos.h
 * ========================================================================= */

#define CMOS_RAM_SIZE       128u
#define CMOS_PORT           0x70u
#define CMOS_DATA           0x71u
#define CMOS_BIT_MASK       0x71u
#define CMOS_ADDR_MASK      0x7Fu
#define CMOS_NMI_DISABLE    0x80u

#define CMOS_SECONDS        0x00u
#define CMOS_SEC_ALARM      0x01u
#define CMOS_MINUTES        0x02u
#define CMOS_MIN_ALARM      0x03u
#define CMOS_HOURS          0x04u
#define CMOS_HR_ALARM       0x05u
#define CMOS_DAY_WEEK       0x06u
#define CMOS_DAY_MONTH      0x07u
#define CMOS_MONTH          0x08u
#define CMOS_YEAR           0x09u
#define CMOS_REG_A          0x0Au
#define CMOS_REG_B          0x0Bu
#define CMOS_REG_C          0x0Cu
#define CMOS_REG_D          0x0Du
#define CMOS_DIAG           0x0Eu
#define CMOS_SHUT_DOWN      0x0Fu
#define CMOS_DISKETTE       0x10u
#define CMOS_DISK           0x12u
#define CMOS_EQUIP          0x14u
#define CMOS_B_M_S_LO       0x15u
#define CMOS_B_M_S_HI       0x16u
#define CMOS_E_M_S_LO       0x17u
#define CMOS_E_M_S_HI       0x18u
#define CMOS_DISK_1         0x19u
#define CMOS_DISK_2         0x1Au
#define CMOS_CKSUM_HI       0x2Eu
#define CMOS_CKSUM_LO       0x2Fu
#define CMOS_CENTURY        0x32u
#define CMOS_INFO128        0x33u

/* Register D */
#define RTC_VRT             0x80u
/* Register C */
#define RTC_C_IRQF          0x80u
#define RTC_C_PF            0x40u
#define RTC_C_AF            0x20u
#define RTC_C_UF            0x10u
/* Register B */
#define RTC_SET             0x80u
#define RTC_PIE             0x40u
#define RTC_AIE             0x20u
#define RTC_UIE             0x10u
#define RTC_SQWE            0x08u
#define RTC_DM              0x04u
#define RTC_24_HR           0x02u
#define RTC_DSE             0x01u
/* Register A */
#define RTC_UIP             0x80u
#define RTC_DV1             0x20u
#define RTC_RS2             0x04u
#define RTC_RS1             0x02u
#define RTC_RS_MASK         0x0Fu

#define REG_A_INIT          (RTC_DV1 | RTC_RS2 | RTC_RS1) /* 0x26 */
#define REG_B_INIT          (RTC_24_HR)                   /* 0x02 */
#define REG_C_INIT          0x00u
#define REG_D_INIT          (RTC_VRT)                     /* 0x80 */
#define FLOP_INIT           0x20u
#define DISK_INIT           0xF0u
#define EQUIP_INIT          0x01u
#define BM_LO_INIT          0x80u
#define BM_HI_INIT          0x02u
#define DISK_EXTEND         0x14u
#define CENT_INIT           0x19u
#define INFO_128_INIT       0x80u

static const uint32_t k_rtc_pir_usec[16] = {
         0u,
      3906u,
      7812u,
       122u,
       244u,
       488u,
       976u,
      1953u,
      3906u,
      7812u,
     15625u,
     31250u,
     62500u,
    125000u,
    250000u,
    500000u
};

static uint8_t  g_cmos[CMOS_RAM_SIZE];
static uint8_t  g_cmos_index;
static uint8_t  g_cmos_nmi_disabled;
static uint8_t  g_cmos_bcd_mode;     /* 1 = BCD (DM==0), 0 = binary (DM==1) */
static uint8_t  g_cmos_24h_mode;     /* 1 = 24h (_24_HR==1), 0 = 12h */
static uint32_t g_rtc_period_usec;

/* Canonical binary time backing regs 0x00..0x09 */
static uint8_t g_rtc_sec;
static uint8_t g_rtc_min;
static uint8_t g_rtc_hour;   /* 0..23 */
static uint8_t g_rtc_wday;   /* 1..7 (Sunday = 1) */
static uint8_t g_rtc_mday;   /* 1..31 */
static uint8_t g_rtc_mon;    /* 1..12 */
static uint8_t g_rtc_year;   /* 0..99 */

static uint8_t cmos_encode_bcd(uint8_t val) {
    uint8_t tens = (uint8_t)(val / 10u);
    uint8_t units = (uint8_t)(val - (uint8_t)(tens * 10u));
    return (uint8_t)((tens << 4) | units);
}

static uint8_t cmos_decode_bcd(uint8_t val) {
    return (uint8_t)((val & 0x0Fu) + ((val >> 4) * 10u));
}

static uint8_t cmos_encode_val(uint8_t val) {
    return g_cmos_bcd_mode ? cmos_encode_bcd(val) : val;
}

static uint8_t cmos_decode_val(uint8_t val) {
    return g_cmos_bcd_mode ? cmos_decode_bcd(val) : val;
}

/* Matches cmos.c yes_24to12 / yes_12to24 */
static uint8_t cmos_conv_24to12(uint8_t x, uint8_t is_bcd) {
    uint8_t twelve = is_bcd ? cmos_encode_bcd(12u) : 12u;
    if (x > twelve) {
        return (uint8_t)((x - twelve) | 0x80u);
    }
    if (x == 0u) {
        return (uint8_t)(twelve | 0x80u);
    }
    return x;
}

static uint8_t cmos_conv_12to24(uint8_t x, uint8_t is_bcd) {
    uint8_t twelve = is_bcd ? cmos_encode_bcd(12u) : 12u;
    if (x == (uint8_t)(0x80u | twelve)) {
        return 0u;
    }
    if (x & 0x80u) {
        return (uint8_t)((x & 0x7Fu) + twelve);
    }
    return x;
}

static void cmos_sync_time_to_regs(void) {
    uint8_t hr_enc = cmos_encode_val(g_rtc_hour);
    g_cmos[CMOS_SECONDS]   = cmos_encode_val(g_rtc_sec);
    g_cmos[CMOS_MINUTES]   = cmos_encode_val(g_rtc_min);
    g_cmos[CMOS_HOURS]     = g_cmos_24h_mode ? hr_enc : cmos_conv_24to12(hr_enc, g_cmos_bcd_mode);
    g_cmos[CMOS_DAY_WEEK]  = cmos_encode_val(g_rtc_wday);
    g_cmos[CMOS_DAY_MONTH] = cmos_encode_val(g_rtc_mday);
    g_cmos[CMOS_MONTH]     = cmos_encode_val(g_rtc_mon);
    g_cmos[CMOS_YEAR]      = cmos_encode_val(g_rtc_year);
}

static uint16_t cmos_compute_checksum(void) {
    uint32_t i;
    uint32_t sum = 0u;
    for (i = CMOS_DISKETTE; i < CMOS_CKSUM_HI; i++) {
        sum += g_cmos[i];
    }
    return (uint16_t)(sum & 0xFFFFu);
}

WASM_EXPORT void cmos_do_checksum(void) {
    uint16_t cksum = cmos_compute_checksum();
    g_cmos[CMOS_CKSUM_HI] = (uint8_t)((cksum >> 8) & 0xFFu);
    g_cmos[CMOS_CKSUM_LO] = (uint8_t)(cksum & 0xFFu);
}

WASM_EXPORT uint32_t cmos_get_checksum(void) {
    return (uint32_t)cmos_compute_checksum();
}

WASM_EXPORT uint8_t cmos_verify_checksum(void) {
    uint16_t expected = cmos_compute_checksum();
    uint16_t stored = (uint16_t)(((uint16_t)g_cmos[CMOS_CKSUM_HI] << 8) | g_cmos[CMOS_CKSUM_LO]);
    return (expected == stored) ? 1u : 0u;
}

WASM_EXPORT uint8_t cmos_bin2bcd(uint8_t val) {
    return cmos_encode_bcd(val);
}

WASM_EXPORT uint8_t cmos_bcd2bin(uint8_t val) {
    return cmos_decode_bcd(val);
}

WASM_EXPORT uint8_t cmos_24to12(uint8_t hour, uint8_t is_bcd) {
    return cmos_conv_24to12(hour, is_bcd ? 1u : 0u);
}

WASM_EXPORT uint8_t cmos_12to24(uint8_t hour, uint8_t is_bcd) {
    return cmos_conv_12to24(hour, is_bcd ? 1u : 0u);
}

WASM_EXPORT void cmos_reset(void) {
    spsys_zero_bytes(g_cmos, CMOS_RAM_SIZE);

    g_cmos[CMOS_REG_A]    = REG_A_INIT;
    g_cmos[CMOS_REG_B]    = REG_B_INIT;
    g_cmos[CMOS_REG_C]    = REG_C_INIT;
    g_cmos[CMOS_REG_D]    = REG_D_INIT;
    g_cmos[CMOS_DISKETTE] = FLOP_INIT;
    g_cmos[CMOS_DISK]     = DISK_INIT;
    g_cmos[CMOS_EQUIP]    = EQUIP_INIT;
    g_cmos[CMOS_B_M_S_LO] = BM_LO_INIT;
    g_cmos[CMOS_B_M_S_HI] = BM_HI_INIT;
    g_cmos[CMOS_DISK_1]   = DISK_EXTEND;
    g_cmos[CMOS_CENTURY]  = CENT_INIT;
    g_cmos[CMOS_INFO128]  = INFO_128_INIT;

    g_cmos_index = CMOS_SHUT_DOWN;
    g_cmos_nmi_disabled = 0u;
    g_cmos_bcd_mode = 1u;  /* DM = 0 in REG_B_INIT */
    g_cmos_24h_mode = 1u;  /* _24_HR = 1 in REG_B_INIT */
    g_rtc_period_usec = k_rtc_pir_usec[REG_A_INIT & RTC_RS_MASK];

    g_rtc_sec  = 0u;
    g_rtc_min  = 0u;
    g_rtc_hour = 0u;
    g_rtc_wday = 1u;
    g_rtc_mday = 1u;
    g_rtc_mon  = 1u;
    g_rtc_year = 0u;
    cmos_sync_time_to_regs();
    cmos_do_checksum();
}

WASM_EXPORT void cmos_set_time(uint8_t sec, uint8_t min, uint8_t hour,
                               uint8_t wday, uint8_t mday, uint8_t mon,
                               uint8_t year) {
    g_rtc_sec  = (uint8_t)(sec % 60u);
    g_rtc_min  = (uint8_t)(min % 60u);
    g_rtc_hour = (uint8_t)(hour % 24u);
    g_rtc_wday = (wday >= 1u && wday <= 7u) ? wday : 1u;
    g_rtc_mday = (mday >= 1u && mday <= 31u) ? mday : 1u;
    g_rtc_mon  = (mon >= 1u && mon <= 12u) ? mon : 1u;
    g_rtc_year = (uint8_t)(year % 100u);
    cmos_sync_time_to_regs();
}

WASM_EXPORT uint8_t cmos_read(uint8_t index) {
    uint8_t idx = (uint8_t)(index & CMOS_ADDR_MASK);
    uint8_t val = g_cmos[idx];

    if (idx == CMOS_REG_A) {
        g_cmos[CMOS_REG_A] = (uint8_t)(g_cmos[CMOS_REG_A] & (uint8_t)(~RTC_UIP));
    } else if (idx == CMOS_REG_C) {
        g_cmos[CMOS_REG_C] = 0u;
    } else if (idx == CMOS_SECONDS) {
        val = cmos_encode_val(g_rtc_sec);
        g_cmos[CMOS_SECONDS] = val;
    } else if (idx == CMOS_MINUTES) {
        val = cmos_encode_val(g_rtc_min);
        g_cmos[CMOS_MINUTES] = val;
    } else if (idx == CMOS_HOURS) {
        uint8_t hr_enc = cmos_encode_val(g_rtc_hour);
        val = g_cmos_24h_mode ? hr_enc : cmos_conv_24to12(hr_enc, g_cmos_bcd_mode);
        g_cmos[CMOS_HOURS] = val;
    } else if (idx == CMOS_DAY_WEEK) {
        val = cmos_encode_val(g_rtc_wday);
        g_cmos[CMOS_DAY_WEEK] = val;
    } else if (idx == CMOS_DAY_MONTH) {
        val = cmos_encode_val(g_rtc_mday);
        g_cmos[CMOS_DAY_MONTH] = val;
    } else if (idx == CMOS_MONTH) {
        val = cmos_encode_val(g_rtc_mon);
        g_cmos[CMOS_MONTH] = val;
    } else if (idx == CMOS_YEAR) {
        val = cmos_encode_val(g_rtc_year);
        g_cmos[CMOS_YEAR] = val;
    }

    return val;
}

WASM_EXPORT void cmos_write(uint8_t index, uint8_t value) {
    uint8_t idx = (uint8_t)(index & CMOS_ADDR_MASK);

    switch (idx) {
    case CMOS_REG_C:
    case CMOS_REG_D:
        /* Read-only registers in MC146818 / cmos.c */
        break;
    case CMOS_REG_B:
        g_cmos_bcd_mode = (value & RTC_DM) ? 0u : 1u;
        g_cmos_24h_mode = (value & RTC_24_HR) ? 1u : 0u;
        g_cmos[CMOS_REG_B] = value;
        cmos_sync_time_to_regs();
        break;
    case CMOS_REG_A:
        /* Bit 7 (UIP) is read-only */
        g_cmos[CMOS_REG_A] = (uint8_t)((g_cmos[CMOS_REG_A] & RTC_UIP) | (value & 0x7Fu));
        g_rtc_period_usec = k_rtc_pir_usec[g_cmos[CMOS_REG_A] & RTC_RS_MASK];
        break;
    case CMOS_SECONDS:
        g_cmos[CMOS_SECONDS] = (uint8_t)((g_cmos[CMOS_SECONDS] & 0x80u) | (value & 0x7Fu));
        g_rtc_sec = (uint8_t)(cmos_decode_val((uint8_t)(value & 0x7Fu)) % 60u);
        break;
    case CMOS_MINUTES:
        g_cmos[CMOS_MINUTES] = value;
        g_rtc_min = (uint8_t)(cmos_decode_val(value) % 60u);
        break;
    case CMOS_HOURS: {
        uint8_t raw = g_cmos_24h_mode ? value : cmos_conv_12to24(value, g_cmos_bcd_mode);
        g_cmos[CMOS_HOURS] = value;
        g_rtc_hour = (uint8_t)(cmos_decode_val(raw) % 24u);
        break;
    }
    case CMOS_DAY_WEEK:
        g_cmos[CMOS_DAY_WEEK] = value;
        g_rtc_wday = cmos_decode_val(value);
        break;
    case CMOS_DAY_MONTH:
        g_cmos[CMOS_DAY_MONTH] = value;
        g_rtc_mday = cmos_decode_val(value);
        break;
    case CMOS_MONTH:
        g_cmos[CMOS_MONTH] = value;
        g_rtc_mon = cmos_decode_val(value);
        break;
    case CMOS_YEAR:
        g_cmos[CMOS_YEAR] = value;
        g_rtc_year = cmos_decode_val(value);
        break;
    default:
        g_cmos[idx] = value;
        break;
    }
}

WASM_EXPORT uint8_t cmos_inb(uint32_t port) {
    uint32_t p = port & CMOS_BIT_MASK;
    if (p == CMOS_DATA) {
        return cmos_read(g_cmos_index);
    }
    return 0xFFu;
}

WASM_EXPORT void cmos_outb(uint32_t port, uint8_t value) {
    uint32_t p = port & CMOS_BIT_MASK;
    if (p == CMOS_PORT) {
        g_cmos_nmi_disabled = (value & CMOS_NMI_DISABLE) ? 1u : 0u;
        g_cmos_index = (uint8_t)(value & CMOS_ADDR_MASK);
    } else if (p == CMOS_DATA) {
        cmos_write(g_cmos_index, value);
    }
}

WASM_EXPORT void cmos_tick_second(void) {
    if (g_cmos[CMOS_REG_B] & RTC_SET) {
        return;
    }
    g_rtc_sec++;
    if (g_rtc_sec >= 60u) {
        g_rtc_sec = 0u;
        g_rtc_min++;
        if (g_rtc_min >= 60u) {
            g_rtc_min = 0u;
            g_rtc_hour++;
            if (g_rtc_hour >= 24u) {
                g_rtc_hour = 0u;
                g_rtc_mday++;
            }
        }
    }
    cmos_sync_time_to_regs();
    if (g_cmos[CMOS_REG_B] & RTC_UIE) {
        g_cmos[CMOS_REG_C] = (uint8_t)(g_cmos[CMOS_REG_C] | RTC_C_UF | RTC_C_IRQF);
        ica_hw_interrupt_internal(ICA_SLAVE, 0u, 1u);
    }
}

WASM_EXPORT uint8_t cmos_get_nmi_disabled(void) {
    return g_cmos_nmi_disabled;
}

WASM_EXPORT uint32_t cmos_get_rtc_period_usec(void) {
    return g_rtc_period_usec;
}

/* =========================================================================
 * 8237A-5 Dual DMA Controller - at_dma.c / dma.h
 * ========================================================================= */

#define DMA_NUM_CONTROLLERS     2u
#define DMA_CH_PER_CTRL         4u
#define DMA_NUM_CHANNELS        8u
#define DMA_CASCADE_CHANNEL     4u

#define DMA_DEMAND_MODE         0u
#define DMA_SINGLE_MODE         1u
#define DMA_BLOCK_MODE          2u
#define DMA_CASCADE_MODE        3u

/* Controller 0 (8-bit, ports 0x00..0x0F) */
#define DMA0_CH0_ADDR           0x00u
#define DMA0_CH0_COUNT          0x01u
#define DMA0_CH1_ADDR           0x02u
#define DMA0_CH1_COUNT          0x03u
#define DMA0_CH2_ADDR           0x04u
#define DMA0_CH2_COUNT          0x05u
#define DMA0_CH3_ADDR           0x06u
#define DMA0_CH3_COUNT          0x07u
#define DMA0_SHARED_REG_A       0x08u /* read: status, write: command */
#define DMA0_WRITE_REQUEST      0x09u
#define DMA0_WRITE_ONE_MASK     0x0Au
#define DMA0_WRITE_MODE         0x0Bu
#define DMA0_CLEAR_FF           0x0Cu
#define DMA0_SHARED_REG_B       0x0Du /* read: temp, write: master clear */
#define DMA0_CLEAR_MASK         0x0Eu
#define DMA0_WRITE_ALL_MASK     0x0Fu

/* Controller 1 (16-bit, ports 0xC0..0xDF) */
#define DMA1_CH4_ADDR           0xC0u
#define DMA1_CH4_COUNT          0xC2u
#define DMA1_CH5_ADDR           0xC4u
#define DMA1_CH5_COUNT          0xC6u
#define DMA1_CH6_ADDR           0xC8u
#define DMA1_CH6_COUNT          0xCAu
#define DMA1_CH7_ADDR           0xCCu
#define DMA1_CH7_COUNT          0xCEu
#define DMA1_SHARED_REG_A       0xD0u
#define DMA1_WRITE_REQUEST      0xD2u
#define DMA1_WRITE_ONE_MASK     0xD4u
#define DMA1_WRITE_MODE         0xD6u
#define DMA1_CLEAR_FF           0xD8u
#define DMA1_SHARED_REG_B       0xDAu
#define DMA1_CLEAR_MASK         0xDCu
#define DMA1_WRITE_ALL_MASK     0xDEu

typedef struct {
    uint8_t current_address[DMA_CH_PER_CTRL][2];
    uint8_t base_address[DMA_CH_PER_CTRL][2];
    uint8_t current_count[DMA_CH_PER_CTRL][2];
    uint8_t base_count[DMA_CH_PER_CTRL][2];
    uint8_t mode[DMA_CH_PER_CTRL];
    uint8_t command;
    uint8_t status;
    uint8_t request;
    uint8_t temporary;
    uint8_t mask;
    uint8_t first_last;
} DmaControllerState;

static DmaControllerState g_dma[DMA_NUM_CONTROLLERS];
static uint8_t g_dma_page[DMA_NUM_CHANNELS];

static void dma_master_clear(uint32_t ctrl) {
    DmaControllerState *dcp = &g_dma[ctrl];
    dcp->command = 0u;
    dcp->status = 0u;
    dcp->request = 0u;
    dcp->temporary = 0u;
    dcp->mask = 0xFFu;
    dcp->first_last = 0u;
}

static uint32_t dma_page_port_to_channel(uint32_t port) {
    switch (port) {
    case 0x87u: return 0u;
    case 0x83u: return 1u;
    case 0x81u: return 2u;
    case 0x82u: return 3u;
    case 0x8Fu: return 4u;
    case 0x8Bu: return 5u;
    case 0x89u: return 6u;
    case 0x8Au: return 7u;
    default:    return 0xFFFFFFFFu;
    }
}

WASM_EXPORT void dma_reset(void) {
    uint32_t ctrl;
    uint32_t ch;

    spsys_zero_bytes((uint8_t *)g_dma, (uint32_t)sizeof(g_dma));
    spsys_zero_bytes(g_dma_page, DMA_NUM_CHANNELS);

    for (ctrl = 0u; ctrl < DMA_NUM_CONTROLLERS; ctrl++) {
        dma_master_clear(ctrl);
        for (ch = 0u; ch < DMA_CH_PER_CTRL; ch++) {
            uint32_t logical = (ctrl * DMA_CH_PER_CTRL) + ch;
            if (logical == DMA_CASCADE_CHANNEL) {
                g_dma[ctrl].mode[ch] = (uint8_t)(DMA_CASCADE_MODE << 6);
            } else {
                g_dma[ctrl].mode[ch] = (uint8_t)(DMA_SINGLE_MODE << 6);
            }
        }
    }
}

WASM_EXPORT uint8_t dma_inb(uint32_t port) {
    DmaControllerState *dcp;
    uint8_t val = 0u;
    uint32_t p;

    if (port <= 0x1Fu) {
        dcp = &g_dma[0];
        p = port & 0x0Fu;
        switch (p) {
        case DMA0_CH0_ADDR:
        case DMA0_CH1_ADDR:
        case DMA0_CH2_ADDR:
        case DMA0_CH3_ADDR: {
            uint32_t ch = (p - DMA0_CH0_ADDR) >> 1;
            val = dcp->current_address[ch][dcp->first_last & 1u];
            dcp->first_last ^= 1u;
            break;
        }
        case DMA0_CH0_COUNT:
        case DMA0_CH1_COUNT:
        case DMA0_CH2_COUNT:
        case DMA0_CH3_COUNT: {
            uint32_t ch = (p - DMA0_CH0_COUNT) >> 1;
            val = dcp->current_count[ch][dcp->first_last & 1u];
            dcp->first_last ^= 1u;
            break;
        }
        case DMA0_SHARED_REG_A:
            val = dcp->status;
            dcp->status = (uint8_t)(dcp->status & 0xF0u);
            break;
        case DMA0_SHARED_REG_B:
            val = dcp->temporary;
            break;
        default:
            break;
        }
    } else if (port >= 0xC0u && port <= 0xDFu) {
        dcp = &g_dma[1];
        p = port & 0xDEu;
        switch (p) {
        case DMA1_CH4_ADDR:
        case DMA1_CH5_ADDR:
        case DMA1_CH6_ADDR:
        case DMA1_CH7_ADDR: {
            uint32_t ch = (p - DMA1_CH4_ADDR) >> 2;
            val = dcp->current_address[ch][dcp->first_last & 1u];
            dcp->first_last ^= 1u;
            break;
        }
        case DMA1_CH4_COUNT:
        case DMA1_CH5_COUNT:
        case DMA1_CH6_COUNT:
        case DMA1_CH7_COUNT: {
            uint32_t ch = (p - DMA1_CH4_COUNT) >> 2;
            val = dcp->current_count[ch][dcp->first_last & 1u];
            dcp->first_last ^= 1u;
            break;
        }
        case DMA1_SHARED_REG_A:
            val = dcp->status;
            dcp->status = (uint8_t)(dcp->status & 0xF0u);
            break;
        case DMA1_SHARED_REG_B:
            val = dcp->temporary;
            break;
        default:
            break;
        }
    }
    return val;
}

WASM_EXPORT void dma_outb(uint32_t port, uint8_t value) {
    DmaControllerState *dcp;
    uint32_t p;

    if (port <= 0x1Fu) {
        dcp = &g_dma[0];
        p = port & 0x0Fu;
        switch (p) {
        case DMA0_CH0_ADDR:
        case DMA0_CH1_ADDR:
        case DMA0_CH2_ADDR:
        case DMA0_CH3_ADDR: {
            uint32_t ch = (p - DMA0_CH0_ADDR) >> 1;
            uint8_t ff = (uint8_t)(dcp->first_last & 1u);
            dcp->current_address[ch][ff] = value;
            dcp->base_address[ch][ff] = value;
            dcp->first_last ^= 1u;
            break;
        }
        case DMA0_CH0_COUNT:
        case DMA0_CH1_COUNT:
        case DMA0_CH2_COUNT:
        case DMA0_CH3_COUNT: {
            uint32_t ch = (p - DMA0_CH0_COUNT) >> 1;
            uint8_t ff = (uint8_t)(dcp->first_last & 1u);
            dcp->current_count[ch][ff] = value;
            dcp->base_count[ch][ff] = value;
            dcp->first_last ^= 1u;
            break;
        }
        case DMA0_SHARED_REG_A:
            dcp->command = value;
            break;
        case DMA0_WRITE_REQUEST:
            if (value & 0x04u) {
                dcp->request = (uint8_t)(dcp->request | (uint8_t)(1u << (value & 0x03u)));
            } else {
                dcp->request = (uint8_t)(dcp->request & (uint8_t)(~(1u << (value & 0x03u))));
            }
            break;
        case DMA0_WRITE_ONE_MASK:
            if (value & 0x04u) {
                dcp->mask = (uint8_t)(dcp->mask | (uint8_t)(1u << (value & 0x03u)));
            } else {
                dcp->mask = (uint8_t)(dcp->mask & (uint8_t)(~(1u << (value & 0x03u))));
            }
            break;
        case DMA0_WRITE_MODE:
            dcp->mode[value & 0x03u] = value;
            break;
        case DMA0_CLEAR_FF:
            dcp->first_last = 0u;
            break;
        case DMA0_SHARED_REG_B:
            dma_master_clear(0u);
            break;
        case DMA0_CLEAR_MASK:
            dcp->mask = 0u;
            break;
        case DMA0_WRITE_ALL_MASK:
            dcp->mask = value;
            break;
        default:
            break;
        }
    } else if (port >= 0xC0u && port <= 0xDFu) {
        dcp = &g_dma[1];
        p = port & 0xDEu;
        switch (p) {
        case DMA1_CH4_ADDR:
        case DMA1_CH5_ADDR:
        case DMA1_CH6_ADDR:
        case DMA1_CH7_ADDR: {
            uint32_t ch = (p - DMA1_CH4_ADDR) >> 2;
            uint8_t ff = (uint8_t)(dcp->first_last & 1u);
            dcp->current_address[ch][ff] = value;
            dcp->base_address[ch][ff] = value;
            dcp->first_last ^= 1u;
            break;
        }
        case DMA1_CH4_COUNT:
        case DMA1_CH5_COUNT:
        case DMA1_CH6_COUNT:
        case DMA1_CH7_COUNT: {
            uint32_t ch = (p - DMA1_CH4_COUNT) >> 2;
            uint8_t ff = (uint8_t)(dcp->first_last & 1u);
            dcp->current_count[ch][ff] = value;
            dcp->base_count[ch][ff] = value;
            dcp->first_last ^= 1u;
            break;
        }
        case DMA1_SHARED_REG_A:
            dcp->command = value;
            break;
        case DMA1_WRITE_REQUEST:
            if (value & 0x04u) {
                dcp->request = (uint8_t)(dcp->request | (uint8_t)(1u << (value & 0x03u)));
            } else {
                dcp->request = (uint8_t)(dcp->request & (uint8_t)(~(1u << (value & 0x03u))));
            }
            break;
        case DMA1_WRITE_ONE_MASK:
            if (value & 0x04u) {
                dcp->mask = (uint8_t)(dcp->mask | (uint8_t)(1u << (value & 0x03u)));
            } else {
                dcp->mask = (uint8_t)(dcp->mask & (uint8_t)(~(1u << (value & 0x03u))));
            }
            break;
        case DMA1_WRITE_MODE:
            dcp->mode[value & 0x03u] = value;
            break;
        case DMA1_CLEAR_FF:
            dcp->first_last = 0u;
            break;
        case DMA1_SHARED_REG_B:
            dma_master_clear(1u);
            break;
        case DMA1_CLEAR_MASK:
            dcp->mask = 0u;
            break;
        case DMA1_WRITE_ALL_MASK:
            dcp->mask = value;
            break;
        default:
            break;
        }
    }
}

WASM_EXPORT uint8_t dma_page_inb(uint32_t port) {
    uint32_t ch = dma_page_port_to_channel(port);
    if (ch < DMA_NUM_CHANNELS) {
        return g_dma_page[ch];
    }
    return 0u;
}

WASM_EXPORT void dma_page_outb(uint32_t port, uint8_t value) {
    uint32_t ch = dma_page_port_to_channel(port);
    if (ch < DMA_NUM_CHANNELS) {
        g_dma_page[ch] = value;
    }
}

WASM_EXPORT void dma_set_page(uint32_t channel, uint8_t page) {
    if (channel < DMA_NUM_CHANNELS) {
        g_dma_page[channel] = page;
    }
}

WASM_EXPORT uint8_t dma_get_page(uint32_t channel) {
    return (channel < DMA_NUM_CHANNELS) ? g_dma_page[channel] : 0u;
}

WASM_EXPORT uint32_t dma_get_address(uint32_t channel) {
    uint32_t ctrl;
    uint32_t ch;
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    ctrl = channel >> 2;
    ch = channel & 3u;
    return (uint32_t)g_dma[ctrl].current_address[ch][0] |
           ((uint32_t)g_dma[ctrl].current_address[ch][1] << 8);
}

WASM_EXPORT uint32_t dma_get_base_address(uint32_t channel) {
    uint32_t ctrl;
    uint32_t ch;
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    ctrl = channel >> 2;
    ch = channel & 3u;
    return (uint32_t)g_dma[ctrl].base_address[ch][0] |
           ((uint32_t)g_dma[ctrl].base_address[ch][1] << 8);
}

WASM_EXPORT uint32_t dma_get_count(uint32_t channel) {
    uint32_t ctrl;
    uint32_t ch;
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    ctrl = channel >> 2;
    ch = channel & 3u;
    return (uint32_t)g_dma[ctrl].current_count[ch][0] |
           ((uint32_t)g_dma[ctrl].current_count[ch][1] << 8);
}

WASM_EXPORT uint32_t dma_get_base_count(uint32_t channel) {
    uint32_t ctrl;
    uint32_t ch;
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    ctrl = channel >> 2;
    ch = channel & 3u;
    return (uint32_t)g_dma[ctrl].base_count[ch][0] |
           ((uint32_t)g_dma[ctrl].base_count[ch][1] << 8);
}

WASM_EXPORT uint32_t dma_get_phys_address(uint32_t channel) {
    uint32_t addr;
    uint32_t page;
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    addr = dma_get_address(channel);
    page = (uint32_t)g_dma_page[channel];
    if (channel < 4u) {
        return (page << 16) | addr;
    }
    /* Channels 5..7 (16-bit): A17..A23 from page D1..D7, A1..A16 from addr, A0 = 0 */
    return ((page & 0xFEu) << 16) | (addr << 1);
}

WASM_EXPORT uint8_t dma_get_mode(uint32_t channel) {
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    return g_dma[channel >> 2].mode[channel & 3u];
}

WASM_EXPORT uint8_t dma_get_mode_transfer_type(uint32_t channel) {
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    return (uint8_t)((g_dma[channel >> 2].mode[channel & 3u] >> 2) & 0x03u);
}

WASM_EXPORT uint8_t dma_get_mode_auto_init(uint32_t channel) {
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    return (uint8_t)((g_dma[channel >> 2].mode[channel & 3u] >> 4) & 0x01u);
}

WASM_EXPORT uint8_t dma_get_mode_address_dec(uint32_t channel) {
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    return (uint8_t)((g_dma[channel >> 2].mode[channel & 3u] >> 5) & 0x01u);
}

WASM_EXPORT uint8_t dma_get_mode_type(uint32_t channel) {
    if (channel >= DMA_NUM_CHANNELS) {
        return 0u;
    }
    return (uint8_t)((g_dma[channel >> 2].mode[channel & 3u] >> 6) & 0x03u);
}

WASM_EXPORT void dma_set_mask(uint32_t channel, uint8_t masked) {
    uint32_t ctrl;
    uint8_t bit;
    if (channel >= DMA_NUM_CHANNELS) {
        return;
    }
    ctrl = channel >> 2;
    bit = (uint8_t)(1u << (channel & 3u));
    if (masked) {
        g_dma[ctrl].mask = (uint8_t)(g_dma[ctrl].mask | bit);
    } else {
        g_dma[ctrl].mask = (uint8_t)(g_dma[ctrl].mask & (uint8_t)(~bit));
    }
}

WASM_EXPORT uint8_t dma_is_masked(uint32_t channel) {
    if (channel >= DMA_NUM_CHANNELS) {
        return 1u;
    }
    return (uint8_t)((g_dma[channel >> 2].mask >> (channel & 3u)) & 0x01u);
}

WASM_EXPORT uint8_t dma_get_mask_reg(uint32_t controller) {
    return (controller < DMA_NUM_CONTROLLERS) ? g_dma[controller].mask : 0xFFu;
}

WASM_EXPORT uint8_t dma_get_status(uint32_t controller) {
    return (controller < DMA_NUM_CONTROLLERS) ? g_dma[controller].status : 0u;
}

WASM_EXPORT uint8_t dma_get_command(uint32_t controller) {
    return (controller < DMA_NUM_CONTROLLERS) ? g_dma[controller].command : 0u;
}

WASM_EXPORT uint8_t dma_get_flip_flop(uint32_t controller) {
    return (controller < DMA_NUM_CONTROLLERS) ? g_dma[controller].first_last : 0u;
}

WASM_EXPORT void dma_clear_flip_flop(uint32_t controller) {
    if (controller < DMA_NUM_CONTROLLERS) {
        g_dma[controller].first_last = 0u;
    }
}

/* =========================================================================
 * Combined reset helper
 * ========================================================================= */

WASM_EXPORT void spsys_reset(void) {
    ica_reset();
    cmos_reset();
    dma_reset();
}
