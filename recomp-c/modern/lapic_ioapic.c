/*
 * Standalone freestanding wasm32 Intel Local APIC (xAPIC / x2APIC) and
 * 82093AA I/O APIC interrupt controller state machines.
 *
 * Specifications and origins:
 *   - Intel 64 and IA-32 Architectures Software Developer's Manual, Vol. 3A,
 *     Chapter 10/11 (Advanced Programmable Interrupt Controller):
 *       xAPIC MMIO base 0xFEE00000 (4 KiB page), x2APIC MSR range 0x802..0x83F,
 *       IA32_APIC_BASE MSR 0x1B, IA32_TSC_DEADLINE MSR 0x6E0.
 *   - Intel 82093AA I/O Advanced Programmable Interrupt Controller Datasheet:
 *       MMIO base 0xFEC00000, IOREGSEL (0x00), IOWIN (0x10), ID (0x00),
 *       VER (0x01 = 0x00170011), ARB (0x02), 24 x 64-bit REDTBL (0x10..0x3F).
 *   - Ported from vibeOS repository reference implementations:
 *       src/dos/apic.ts
 *       rust/crates/vibe-dev/src/apic.rs
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + explicit loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Architectural constants ---- */

#define APIC_MODULE_VERSION         0x00010014u

#define LOCAL_APIC_BASE             0xFEE00000u
#define LOCAL_APIC_SIZE             0x00001000u
#define IO_APIC_BASE                0xFEC00000u
#define IO_APIC_SIZE                0x00001000u

#define LAPIC_VERSION_REG           0x00050014u /* Ver 0x14, Max LVT 5 (6 entries) */
#define IOAPIC_VERSION_REG          0x00170011u /* Ver 0x11, Max Redir 23 (24 entries) */

#define LAPIC_MAX_INSTANCES         4u
#define IOAPIC_ENTRIES              24u
#define LAPIC_IPI_QUEUE_CAP         16u
#define LAPIC_EOI_QUEUE_CAP         16u
#define IOAPIC_DELIVERY_QUEUE_CAP   32u

/* IA32_APIC_BASE MSR bits */
#define MSR_IA32_APIC_BASE          0x0000001Bu
#define MSR_IA32_TSC_DEADLINE       0x000006E0u
#define MSR_X2APIC_BASE             0x00000800u
#define MSR_X2APIC_END              0x0000083Fu
#define MSR_X2APIC_SELF_IPI         0x0000083Fu

#define APIC_BASE_BSP               (1u << 8)
#define APIC_BASE_EXTD              (1u << 10)  /* x2APIC enable */
#define APIC_BASE_EN                (1u << 11)  /* global xAPIC enable */

/* APIC delivery modes */
#define APIC_DELIVERY_FIXED         0u
#define APIC_DELIVERY_LOWEST        1u
#define APIC_DELIVERY_SMI           2u
#define APIC_DELIVERY_NMI           4u
#define APIC_DELIVERY_INIT          5u
#define APIC_DELIVERY_SIPI          6u
#define APIC_DELIVERY_EXTINT        7u

/* APIC destination shorthands */
#define APIC_SHORTHAND_NONE         0u
#define APIC_SHORTHAND_SELF         1u
#define APIC_SHORTHAND_ALL_INCL     2u
#define APIC_SHORTHAND_ALL_EXCL     3u

/* LVT bits */
#define LVT_MASKED                  (1u << 16)
#define LVT_TIMER_MODE_SHIFT        17u
#define LVT_TIMER_MODE_MASK         (3u << 17)
#define LVT_TIMER_ONESHOT           0u
#define LVT_TIMER_PERIODIC          1u
#define LVT_TIMER_TSC_DEADLINE      2u

/* ICR bits */
#define ICR_DELIVERY_STATUS         (1u << 12)
#define ICR_LEVEL_ASSERT            (1u << 14)
#define ICR_TRIGGER_LEVEL           (1u << 15)

/* I/O APIC redirection bits */
#define IOAPIC_REDIR_VECTOR_MASK    0x000000FFu
#define IOAPIC_REDIR_DELMOD_SHIFT   8u
#define IOAPIC_REDIR_DELMOD_MASK    0x00000700u
#define IOAPIC_REDIR_DESTMODE_BIT   (1u << 11)
#define IOAPIC_REDIR_DELIVS_BIT     (1u << 12)
#define IOAPIC_REDIR_POLARITY_BIT   (1u << 13)
#define IOAPIC_REDIR_REMOTE_IRR_BIT (1u << 14)
#define IOAPIC_REDIR_TRIGGER_BIT    (1u << 15)
#define IOAPIC_REDIR_MASK_BIT       (1u << 16)
#define IOAPIC_REDIR_RO_MASK        (IOAPIC_REDIR_DELIVS_BIT | IOAPIC_REDIR_REMOTE_IRR_BIT)

/* xAPIC MMIO register offsets */
#define LAPIC_REG_ID                0x020u
#define LAPIC_REG_VERSION           0x030u
#define LAPIC_REG_TPR               0x080u
#define LAPIC_REG_APR               0x090u
#define LAPIC_REG_PPR               0x0A0u
#define LAPIC_REG_EOI               0x0B0u
#define LAPIC_REG_RRD               0x0C0u
#define LAPIC_REG_LDR               0x0D0u
#define LAPIC_REG_DFR               0x0E0u
#define LAPIC_REG_SVR               0x0F0u
#define LAPIC_REG_ISR_BASE          0x100u
#define LAPIC_REG_TMR_BASE          0x180u
#define LAPIC_REG_IRR_BASE          0x200u
#define LAPIC_REG_ESR               0x280u
#define LAPIC_REG_LVT_CMCI          0x2F0u
#define LAPIC_REG_ICR_LO            0x300u
#define LAPIC_REG_ICR_HI            0x310u
#define LAPIC_REG_LVT_TIMER         0x320u
#define LAPIC_REG_LVT_THERMAL       0x330u
#define LAPIC_REG_LVT_PERF          0x340u
#define LAPIC_REG_LVT_LINT0         0x350u
#define LAPIC_REG_LVT_LINT1         0x360u
#define LAPIC_REG_LVT_ERROR         0x370u
#define LAPIC_REG_TIMER_INIT        0x380u
#define LAPIC_REG_TIMER_CURR        0x390u
#define LAPIC_REG_TIMER_DIV         0x3E0u

/* I/O APIC MMIO offsets */
#define IOAPIC_MMIO_REGSEL          0x00u
#define IOAPIC_MMIO_WIN             0x10u

/* I/O APIC indirect register indices */
#define IOAPIC_IND_ID               0x00u
#define IOAPIC_IND_VER              0x01u
#define IOAPIC_IND_ARB              0x02u
#define IOAPIC_IND_REDTBL_BASE      0x10u
#define IOAPIC_IND_REDTBL_END       0x3Fu

/* Timer divisor shifts: code = ((div & 8) >> 1) | (div & 3) -> [2,4,8,16,32,64,128,1] */
static const BYTE g_timer_div_shifts[8] = { 1u, 2u, 3u, 4u, 5u, 6u, 7u, 0u };

/* ---- State structures ---- */

typedef struct {
    DWORD dest;
    BYTE  dest_mode;
    BYTE  delivery_mode;
    BYTE  vector;
    BYTE  shorthand;
} LapicIpi;

typedef struct {
    BYTE  vector;
    BYTE  dest;
    BYTE  dest_mode;
    BYTE  delivery_mode;
    BYTE  level;
    BYTE  polarity;
    BYTE  gsi;
    BYTE  reserved;
} IoApicDelivery;

typedef struct {
    DWORD apic_id;
    DWORD tpr;
    DWORD ldr;
    DWORD dfr;
    DWORD svr;
    DWORD isr[8];
    DWORD tmr[8];
    DWORD irr[8];
    DWORD esr;
    DWORD icr_lo;
    DWORD icr_hi;
    DWORD x2apic_icr_dest;
    QWORD apic_base_msr;
    QWORD tsc_deadline;
    DWORD lvt_cmci;
    DWORD lvt_timer;
    DWORD lvt_thermal;
    DWORD lvt_perf;
    DWORD lvt_lint0;
    DWORD lvt_lint1;
    DWORD lvt_error;
    DWORD timer_initial_count;
    DWORD timer_current_count;
    DWORD timer_divide_config;
    DWORD timer_cycle_accum;
    BYTE  cr8;
    BYTE  x2apic_enabled;
    BYTE  pad0;
    BYTE  pad1;
    /* IPI queue (ring buffer) */
    LapicIpi ipi_q[LAPIC_IPI_QUEUE_CAP];
    DWORD ipi_head;
    DWORD ipi_tail;
    DWORD ipi_count;
    /* EOI queue (ring buffer) */
    BYTE  eoi_q[LAPIC_EOI_QUEUE_CAP];
    DWORD eoi_head;
    DWORD eoi_tail;
    DWORD eoi_count;
    /* Stats */
    DWORD stat_irqs_raised;
    DWORD stat_irqs_accepted;
    DWORD stat_eois;
    DWORD stat_timer_fires;
    DWORD stat_ipis_sent;
} LocalApicState;

typedef struct {
    DWORD io_apic_id;
    DWORD reg_sel;
    DWORD redir_lo[IOAPIC_ENTRIES];
    DWORD redir_hi[IOAPIC_ENTRIES];
    DWORD irq_line_state;
    DWORD remote_irr;
    /* Delivery queue (ring buffer) */
    IoApicDelivery del_q[IOAPIC_DELIVERY_QUEUE_CAP];
    DWORD del_head;
    DWORD del_tail;
    DWORD del_count;
    /* Stats */
    DWORD stat_deliveries;
    DWORD stat_eoi_redeliveries;
    DWORD stat_masked_drops;
} IoApicState;

/* Static state: zero large buffers on wasm32 stack. */
static LocalApicState g_lapic[LAPIC_MAX_INSTANCES];
static IoApicState    g_ioapic;
static DWORD          g_last_ipi_packed;
static DWORD          g_last_delivery_packed;
static DWORD          g_last_delivery_hi;
static BYTE           g_initialized;

/* ---- Internal helpers ---- */

INTERNAL DWORD clz32_u(DWORD x) {
    if (x == 0u) {
        return 32u;
    }
    return (DWORD)__builtin_clz(x);
}

INTERNAL void zero_dwords(DWORD *dst, DWORD count) {
    volatile DWORD *v = dst;
    DWORD i;
    for (i = 0u; i < count; i++) {
        v[i] = 0u;
    }
}

INTERNAL LocalApicState *lapic_ptr(DWORD idx) {
    if (idx >= LAPIC_MAX_INSTANCES) {
        idx = 0u;
    }
    return &g_lapic[idx];
}

INTERNAL INT32 find_highest_vector(const DWORD regs[8]) {
    INT32 i;
    for (i = 7; i >= 0; i--) {
        DWORD w = regs[i];
        if (w != 0u) {
            INT32 bit = (INT32)(31u - clz32_u(w));
            INT32 vec = (i << 5) | bit;
            return (vec >= 16) ? vec : -1;
        }
    }
    return -1;
}

INTERNAL INT32 lapic_clear_highest_isr(LocalApicState *s) {
    INT32 i;
    for (i = 7; i >= 0; i--) {
        DWORD w = s->isr[i];
        if (w != 0u) {
            DWORD bit = 31u - clz32_u(w);
            s->isr[i] = w & ~(1u << bit);
            return (i << 5) | (INT32)bit;
        }
    }
    return -1;
}

INTERNAL void lapic_push_ipi(
    LocalApicState *s,
    DWORD dest,
    BYTE dest_mode,
    BYTE delivery_mode,
    BYTE vector,
    BYTE shorthand
) {
    LapicIpi *slot = &s->ipi_q[s->ipi_tail];
    slot->dest = dest;
    slot->dest_mode = dest_mode & 1u;
    slot->delivery_mode = delivery_mode & 7u;
    slot->vector = vector;
    slot->shorthand = shorthand & 3u;
    s->ipi_tail = (s->ipi_tail + 1u) % LAPIC_IPI_QUEUE_CAP;
    if (s->ipi_count < LAPIC_IPI_QUEUE_CAP) {
        s->ipi_count++;
    } else {
        s->ipi_head = (s->ipi_head + 1u) % LAPIC_IPI_QUEUE_CAP;
    }
    s->stat_ipis_sent++;
    g_last_ipi_packed =
        ((DWORD)vector) |
        ((DWORD)(delivery_mode & 7u) << 8) |
        ((DWORD)(dest_mode & 1u) << 11) |
        ((DWORD)(shorthand & 3u) << 18) |
        ((dest & 0xFFu) << 24);
}

INTERNAL void lapic_push_eoi(LocalApicState *s, BYTE vector) {
    s->eoi_q[s->eoi_tail] = vector;
    s->eoi_tail = (s->eoi_tail + 1u) % LAPIC_EOI_QUEUE_CAP;
    if (s->eoi_count < LAPIC_EOI_QUEUE_CAP) {
        s->eoi_count++;
    } else {
        s->eoi_head = (s->eoi_head + 1u) % LAPIC_EOI_QUEUE_CAP;
    }
    s->stat_eois++;
}

INTERNAL void ioapic_push_delivery(IoApicState *io, DWORD gsi) {
    DWORD lo = io->redir_lo[gsi];
    DWORD hi = io->redir_hi[gsi];
    BYTE vec = (BYTE)(lo & 0xFFu);
    BYTE delmod = (BYTE)((lo >> 8) & 7u);
    BYTE dest_mode = (BYTE)((lo >> 11) & 1u);
    BYTE polarity = (BYTE)((lo >> 13) & 1u);
    BYTE level = (BYTE)((lo >> 15) & 1u);
    BYTE dest = (BYTE)((hi >> 24) & 0xFFu);

    IoApicDelivery *slot = &io->del_q[io->del_tail];
    slot->vector = vec;
    slot->dest = dest;
    slot->dest_mode = dest_mode;
    slot->delivery_mode = delmod;
    slot->level = level;
    slot->polarity = polarity;
    slot->gsi = (BYTE)gsi;
    slot->reserved = 0u;

    io->del_tail = (io->del_tail + 1u) % IOAPIC_DELIVERY_QUEUE_CAP;
    if (io->del_count < IOAPIC_DELIVERY_QUEUE_CAP) {
        io->del_count++;
    } else {
        io->del_head = (io->del_head + 1u) % IOAPIC_DELIVERY_QUEUE_CAP;
    }
    io->stat_deliveries++;

    g_last_delivery_packed =
        ((DWORD)vec) |
        ((DWORD)delmod << 8) |
        ((DWORD)dest_mode << 11) |
        ((DWORD)polarity << 13) |
        ((DWORD)level << 15) |
        ((DWORD)gsi << 16) |
        ((DWORD)dest << 24);
    g_last_delivery_hi = hi;
}

INTERNAL DWORD lapic_effective_tpr_class(const LocalApicState *s) {
    return (DWORD)(s->cr8 & 0x0Fu);
}

INTERNAL DWORD lapic_compute_ppr(const LocalApicState *s) {
    INT32 hi = find_highest_vector(s->isr);
    DWORD isr_class = (hi >= 16) ? ((DWORD)hi >> 4) : 0u;
    DWORD tpr_class = lapic_effective_tpr_class(s);
    if (tpr_class >= isr_class) {
        if (tpr_class > ((s->tpr >> 4) & 0x0Fu)) {
            return tpr_class << 4;
        }
        return s->tpr;
    }
    return isr_class << 4;
}

INTERNAL DWORD lapic_timer_divisor_shift(const LocalApicState *s) {
    DWORD code = ((s->timer_divide_config & 8u) >> 1) | (s->timer_divide_config & 3u);
    return (DWORD)g_timer_div_shifts[code & 7u];
}

INTERNAL void lapic_reset_one(LocalApicState *s, DWORD apic_id) {
    s->apic_id = apic_id & 0xFFu;
    s->tpr = 0u;
    s->ldr = 0u;
    s->dfr = 0xFFFFFFFFu;
    s->svr = 0x000000FFu;
    zero_dwords(s->isr, 8u);
    zero_dwords(s->tmr, 8u);
    zero_dwords(s->irr, 8u);
    s->esr = 0u;
    s->icr_lo = 0u;
    s->icr_hi = 0u;
    s->x2apic_icr_dest = 0u;
    s->apic_base_msr = (QWORD)LOCAL_APIC_BASE | (QWORD)APIC_BASE_EN |
                       ((apic_id == 0u) ? (QWORD)APIC_BASE_BSP : 0u);
    s->tsc_deadline = 0u;
    s->lvt_cmci = LVT_MASKED;
    s->lvt_timer = LVT_MASKED;
    s->lvt_thermal = LVT_MASKED;
    s->lvt_perf = LVT_MASKED;
    s->lvt_lint0 = LVT_MASKED;
    s->lvt_lint1 = LVT_MASKED;
    s->lvt_error = LVT_MASKED;
    s->timer_initial_count = 0u;
    s->timer_current_count = 0u;
    s->timer_divide_config = 0u;
    s->timer_cycle_accum = 0u;
    s->cr8 = 0u;
    s->x2apic_enabled = 0u;
    s->pad0 = 0u;
    s->pad1 = 0u;
    s->ipi_head = 0u;
    s->ipi_tail = 0u;
    s->ipi_count = 0u;
    s->eoi_head = 0u;
    s->eoi_tail = 0u;
    s->eoi_count = 0u;
    s->stat_irqs_raised = 0u;
    s->stat_irqs_accepted = 0u;
    s->stat_eois = 0u;
    s->stat_timer_fires = 0u;
    s->stat_ipis_sent = 0u;
}

INTERNAL void ioapic_reset_state(IoApicState *io, DWORD id) {
    DWORD i;
    io->io_apic_id = id & 0xFFu;
    io->reg_sel = 0u;
    for (i = 0u; i < IOAPIC_ENTRIES; i++) {
        io->redir_lo[i] = IOAPIC_REDIR_MASK_BIT;
        io->redir_hi[i] = 0u;
    }
    io->irq_line_state = 0u;
    io->remote_irr = 0u;
    io->del_head = 0u;
    io->del_tail = 0u;
    io->del_count = 0u;
    io->stat_deliveries = 0u;
    io->stat_eoi_redeliveries = 0u;
    io->stat_masked_drops = 0u;
}

INTERNAL void ensure_init(void) {
    if (!g_initialized) {
        DWORD i;
        for (i = 0u; i < LAPIC_MAX_INSTANCES; i++) {
            lapic_reset_one(&g_lapic[i], i);
        }
        ioapic_reset_state(&g_ioapic, 0u);
        g_last_ipi_packed = 0u;
        g_last_delivery_packed = 0u;
        g_last_delivery_hi = 0u;
        g_initialized = 1u;
    }
}

INTERNAL void lapic_raise_vector_internal(LocalApicState *s, BYTE vector, BYTE level) {
    DWORD idx;
    DWORD mask;
    if (vector < 16u) {
        return;
    }
    idx = (DWORD)vector >> 5;
    mask = 1u << ((DWORD)vector & 31u);
    s->irr[idx] |= mask;
    if (level != 0u) {
        s->tmr[idx] |= mask;
    } else {
        s->tmr[idx] &= ~mask;
    }
    s->stat_irqs_raised++;
}

INTERNAL void lapic_do_eoi(LocalApicState *s) {
    INT32 vec = lapic_clear_highest_isr(s);
    if (vec >= 0) {
        lapic_push_eoi(s, (BYTE)vec);
    }
}

INTERNAL DWORD lapic_read_reg(const LocalApicState *s, DWORD offset) {
    DWORD reg = offset & 0xFF0u;
    if (reg >= LAPIC_REG_ISR_BASE && reg <= 0x170u) {
        return s->isr[(reg - LAPIC_REG_ISR_BASE) >> 4];
    }
    if (reg >= LAPIC_REG_TMR_BASE && reg <= 0x1F0u) {
        return s->tmr[(reg - LAPIC_REG_TMR_BASE) >> 4];
    }
    if (reg >= LAPIC_REG_IRR_BASE && reg <= 0x270u) {
        return s->irr[(reg - LAPIC_REG_IRR_BASE) >> 4];
    }
    switch (reg) {
        case LAPIC_REG_ID:
            if (s->x2apic_enabled != 0u) {
                return s->apic_id;
            }
            return (s->apic_id & 0xFFu) << 24;
        case LAPIC_REG_VERSION:
            return LAPIC_VERSION_REG;
        case LAPIC_REG_TPR:
            return s->tpr;
        case LAPIC_REG_APR:
            return 0u;
        case LAPIC_REG_PPR:
            return lapic_compute_ppr(s);
        case LAPIC_REG_EOI:
            return 0u;
        case LAPIC_REG_RRD:
            return 0u;
        case LAPIC_REG_LDR:
            return s->ldr;
        case LAPIC_REG_DFR:
            return s->dfr;
        case LAPIC_REG_SVR:
            return s->svr;
        case LAPIC_REG_ESR:
            return s->esr;
        case LAPIC_REG_LVT_CMCI:
            return s->lvt_cmci;
        case LAPIC_REG_ICR_LO:
            return s->icr_lo;
        case LAPIC_REG_ICR_HI:
            return s->icr_hi;
        case LAPIC_REG_LVT_TIMER:
            return s->lvt_timer;
        case LAPIC_REG_LVT_THERMAL:
            return s->lvt_thermal;
        case LAPIC_REG_LVT_PERF:
            return s->lvt_perf;
        case LAPIC_REG_LVT_LINT0:
            return s->lvt_lint0;
        case LAPIC_REG_LVT_LINT1:
            return s->lvt_lint1;
        case LAPIC_REG_LVT_ERROR:
            return s->lvt_error;
        case LAPIC_REG_TIMER_INIT:
            return s->timer_initial_count;
        case LAPIC_REG_TIMER_CURR:
            return s->timer_current_count;
        case LAPIC_REG_TIMER_DIV:
            return s->timer_divide_config;
        default:
            return 0u;
    }
}

INTERNAL void lapic_write_reg(LocalApicState *s, DWORD offset, DWORD v) {
    DWORD reg = offset & 0xFF0u;
    switch (reg) {
        case LAPIC_REG_ID:
            if (s->x2apic_enabled == 0u) {
                s->apic_id = (v >> 24) & 0xFFu;
            }
            break;
        case LAPIC_REG_TPR:
            s->tpr = v & 0xFFu;
            s->cr8 = (BYTE)((v >> 4) & 0x0Fu);
            break;
        case LAPIC_REG_EOI:
            lapic_do_eoi(s);
            break;
        case LAPIC_REG_LDR:
            if (s->x2apic_enabled == 0u) {
                s->ldr = v & 0xFF000000u;
            }
            break;
        case LAPIC_REG_DFR:
            if (s->x2apic_enabled == 0u) {
                s->dfr = v | 0x0FFFFFFFu;
            }
            break;
        case LAPIC_REG_SVR:
            s->svr = v & 0x1FFFu;
            break;
        case LAPIC_REG_ESR:
            s->esr = 0u;
            break;
        case LAPIC_REG_LVT_CMCI:
            s->lvt_cmci = v;
            break;
        case LAPIC_REG_ICR_LO: {
            BYTE vector = (BYTE)(v & 0xFFu);
            BYTE delmod = (BYTE)((v >> 8) & 7u);
            BYTE dest_mode = (BYTE)((v >> 11) & 1u);
            BYTE shorthand = (BYTE)((v >> 18) & 3u);
            DWORD deassert = (delmod == APIC_DELIVERY_INIT && (((v >> 14) & 3u) == 2u));
            /* Delivery status (bit 12) reads clear so polling guests see completion. */
            s->icr_lo = v & ~ICR_DELIVERY_STATUS;
            if (!deassert) {
                DWORD dest = (s->x2apic_enabled != 0u)
                    ? s->x2apic_icr_dest
                    : ((s->icr_hi >> 24) & 0xFFu);
                lapic_push_ipi(s, dest, dest_mode, delmod, vector, shorthand);
            }
            break;
        }
        case LAPIC_REG_ICR_HI:
            s->icr_hi = v & 0xFF000000u;
            s->x2apic_icr_dest = v >> 24;
            break;
        case LAPIC_REG_LVT_TIMER:
            if (((s->lvt_timer ^ v) & LVT_TIMER_MODE_MASK) != 0u) {
                s->tsc_deadline = 0u;
            }
            s->lvt_timer = v;
            break;
        case LAPIC_REG_LVT_THERMAL:
            s->lvt_thermal = v;
            break;
        case LAPIC_REG_LVT_PERF:
            s->lvt_perf = v;
            break;
        case LAPIC_REG_LVT_LINT0:
            s->lvt_lint0 = v;
            break;
        case LAPIC_REG_LVT_LINT1:
            s->lvt_lint1 = v;
            break;
        case LAPIC_REG_LVT_ERROR:
            s->lvt_error = v;
            break;
        case LAPIC_REG_TIMER_INIT:
            s->timer_initial_count = v;
            s->timer_current_count = v;
            s->timer_cycle_accum = 0u;
            break;
        case LAPIC_REG_TIMER_DIV:
            s->timer_divide_config = v & 0x0Bu;
            break;
        default:
            break;
    }
}

INTERNAL void ioapic_do_handle_eoi(IoApicState *io, BYTE vector) {
    DWORD g;
    for (g = 0u; g < IOAPIC_ENTRIES; g++) {
        DWORD bit = 1u << g;
        DWORD lo;
        if ((io->remote_irr & bit) == 0u) {
            continue;
        }
        lo = io->redir_lo[g];
        if ((BYTE)(lo & 0xFFu) != vector) {
            continue;
        }
        io->remote_irr &= ~bit;
        io->redir_lo[g] &= ~IOAPIC_REDIR_REMOTE_IRR_BIT;
        if (((lo & IOAPIC_REDIR_TRIGGER_BIT) != 0u) &&
            ((lo & IOAPIC_REDIR_MASK_BIT) == 0u) &&
            ((io->irq_line_state & bit) != 0u)) {
            io->remote_irr |= bit;
            io->redir_lo[g] |= IOAPIC_REDIR_REMOTE_IRR_BIT;
            io->stat_eoi_redeliveries++;
            ioapic_push_delivery(io, g);
        }
    }
}

INTERNAL DWORD ioapic_read_indirect(const IoApicState *io, DWORD sel) {
    switch (sel) {
        case IOAPIC_IND_ID:
        case IOAPIC_IND_ARB:
            return (io->io_apic_id & 0xFFu) << 24;
        case IOAPIC_IND_VER:
            return IOAPIC_VERSION_REG;
        default:
            if (sel >= IOAPIC_IND_REDTBL_BASE && sel <= IOAPIC_IND_REDTBL_END) {
                DWORD idx = (sel - IOAPIC_IND_REDTBL_BASE) >> 1;
                if (idx >= IOAPIC_ENTRIES) {
                    return 0u;
                }
                if ((sel & 1u) == 0u) {
                    DWORD remote = ((io->remote_irr >> idx) & 1u) << 14;
                    return (io->redir_lo[idx] & ~IOAPIC_REDIR_REMOTE_IRR_BIT) | remote;
                }
                return io->redir_hi[idx];
            }
            return 0u;
    }
}

INTERNAL void ioapic_write_indirect(IoApicState *io, DWORD sel, DWORD v) {
    DWORD idx;
    DWORD bit;
    DWORD level;
    DWORD remote;
    if (sel == IOAPIC_IND_ID) {
        io->io_apic_id = (v >> 24) & 0xFFu;
        return;
    }
    if (sel < IOAPIC_IND_REDTBL_BASE || sel > IOAPIC_IND_REDTBL_END) {
        return;
    }
    idx = (sel - IOAPIC_IND_REDTBL_BASE) >> 1;
    if (idx >= IOAPIC_ENTRIES) {
        return;
    }
    if ((sel & 1u) != 0u) {
        io->redir_hi[idx] = v & 0xFF000000u;
        return;
    }
    bit = 1u << idx;
    level = ((v & IOAPIC_REDIR_TRIGGER_BIT) != 0u) ? 1u : 0u;
    if (level == 0u) {
        io->remote_irr &= ~bit;
    }
    remote = ((io->remote_irr >> idx) & 1u) << 14;
    io->redir_lo[idx] = (v & ~IOAPIC_REDIR_RO_MASK) | remote;
    /* Unmasking an already-asserted level line delivers immediately. */
    if (level != 0u &&
        (io->redir_lo[idx] & IOAPIC_REDIR_MASK_BIT) == 0u &&
        (io->irq_line_state & bit) != 0u &&
        (io->remote_irr & bit) == 0u) {
        io->remote_irr |= bit;
        io->redir_lo[idx] |= IOAPIC_REDIR_REMOTE_IRR_BIT;
        ioapic_push_delivery(io, idx);
    }
}

/* ---- Exported module info ---- */

WASM_EXPORT DWORD apic_module_version(void) {
    return APIC_MODULE_VERSION;
}

WASM_EXPORT DWORD apic_init(void) {
    DWORD i;
    for (i = 0u; i < LAPIC_MAX_INSTANCES; i++) {
        lapic_reset_one(&g_lapic[i], i);
    }
    ioapic_reset_state(&g_ioapic, 0u);
    g_last_ipi_packed = 0u;
    g_last_delivery_packed = 0u;
    g_last_delivery_hi = 0u;
    g_initialized = 1u;
    return APIC_MODULE_VERSION;
}

WASM_EXPORT DWORD apic_local_base(void) {
    return LOCAL_APIC_BASE;
}

WASM_EXPORT DWORD apic_io_base(void) {
    return IO_APIC_BASE;
}

WASM_EXPORT DWORD apic_max_lapics(void) {
    return LAPIC_MAX_INSTANCES;
}

/* ---- Exported Local APIC API ---- */

WASM_EXPORT void lapic_reset(DWORD idx, DWORD apic_id) {
    ensure_init();
    lapic_reset_one(lapic_ptr(idx), apic_id);
}

WASM_EXPORT DWORD lapic_is_enabled(DWORD idx) {
    ensure_init();
    return ((lapic_ptr(idx)->svr & 0x100u) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD lapic_is_x2apic(DWORD idx) {
    ensure_init();
    return (DWORD)lapic_ptr(idx)->x2apic_enabled;
}

WASM_EXPORT void lapic_set_x2apic(DWORD idx, DWORD enable) {
    LocalApicState *s;
    ensure_init();
    s = lapic_ptr(idx);
    if (enable != 0u) {
        s->x2apic_enabled = 1u;
        s->apic_base_msr |= ((QWORD)APIC_BASE_EN | (QWORD)APIC_BASE_EXTD);
        /* x2APIC derives LDR from APIC ID (cluster + bitmask). */
        s->ldr = ((s->apic_id >> 4) << 16) | (1u << (s->apic_id & 0x0Fu));
    } else {
        s->x2apic_enabled = 0u;
        s->apic_base_msr &= ~(QWORD)APIC_BASE_EXTD;
    }
}

WASM_EXPORT DWORD lapic_read32(DWORD idx, DWORD offset) {
    ensure_init();
    return lapic_read_reg(lapic_ptr(idx), offset);
}

WASM_EXPORT void lapic_write32(DWORD idx, DWORD offset, DWORD value) {
    ensure_init();
    lapic_write_reg(lapic_ptr(idx), offset, value);
}

WASM_EXPORT DWORD lapic_read_sized(DWORD idx, DWORD offset, BYTE size) {
    DWORD w;
    DWORD shift;
    ensure_init();
    w = lapic_read_reg(lapic_ptr(idx), offset & ~3u);
    shift = (offset & 3u) * 8u;
    if (size == 1u) {
        return (w >> shift) & 0xFFu;
    }
    if (size == 2u) {
        return (w >> shift) & 0xFFFFu;
    }
    return w;
}

WASM_EXPORT void lapic_write_sized(DWORD idx, DWORD offset, BYTE size, DWORD value) {
    LocalApicState *s;
    DWORD aligned;
    DWORD shift;
    DWORD mask;
    DWORD cur;
    DWORD next;
    ensure_init();
    s = lapic_ptr(idx);
    if (size == 4u) {
        lapic_write_reg(s, offset, value);
        return;
    }
    aligned = offset & ~3u;
    shift = (offset & 3u) * 8u;
    mask = (size == 1u) ? 0xFFu : 0xFFFFu;
    cur = lapic_read_reg(s, aligned);
    next = (cur & ~(mask << shift)) | ((value & mask) << shift);
    lapic_write_reg(s, aligned, next);
}

/* x2APIC MSR read/write (returns 64-bit value for MSR 0x1B, 0x6E0, 0x802..0x83F). */
WASM_EXPORT QWORD lapic_rdmsr(DWORD idx, DWORD msr) {
    LocalApicState *s;
    DWORD reg;
    ensure_init();
    s = lapic_ptr(idx);
    if (msr == MSR_IA32_APIC_BASE) {
        return s->apic_base_msr;
    }
    if (msr == MSR_IA32_TSC_DEADLINE) {
        return s->tsc_deadline;
    }
    if (msr < MSR_X2APIC_BASE || msr > MSR_X2APIC_END) {
        return 0u;
    }
    if (msr == 0x830u) {
        return ((QWORD)s->x2apic_icr_dest << 32) | (QWORD)s->icr_lo;
    }
    if (msr == 0x802u) {
        return (QWORD)s->apic_id;
    }
    if (msr == 0x80Du) {
        return (QWORD)s->ldr;
    }
    if (msr == 0x80Eu || msr == 0x831u || msr == MSR_X2APIC_SELF_IPI) {
        /* DFR, ICR_HI (0x310), and SELF_IPI are invalid/WO in x2APIC mode. */
        return 0u;
    }
    reg = (msr - MSR_X2APIC_BASE) << 4;
    return (QWORD)lapic_read_reg(s, reg);
}

WASM_EXPORT DWORD lapic_wrmsr(DWORD idx, DWORD msr, QWORD value) {
    LocalApicState *s;
    DWORD reg;
    ensure_init();
    s = lapic_ptr(idx);
    if (msr == MSR_IA32_APIC_BASE) {
        s->apic_base_msr = (value & 0xFFFFFFFFFFFFF000ULL) |
                           (value & ((QWORD)APIC_BASE_EN | (QWORD)APIC_BASE_EXTD)) |
                           (s->apic_base_msr & (QWORD)APIC_BASE_BSP);
        if ((value & (QWORD)APIC_BASE_EXTD) != 0u) {
            s->x2apic_enabled = 1u;
            s->ldr = ((s->apic_id >> 4) << 16) | (1u << (s->apic_id & 0x0Fu));
        } else {
            s->x2apic_enabled = 0u;
        }
        return 1u;
    }
    if (msr == MSR_IA32_TSC_DEADLINE) {
        if (((s->lvt_timer >> LVT_TIMER_MODE_SHIFT) & 3u) == LVT_TIMER_TSC_DEADLINE) {
            s->tsc_deadline = value;
        } else {
            s->tsc_deadline = 0u;
        }
        return 1u;
    }
    if (msr < MSR_X2APIC_BASE || msr > MSR_X2APIC_END) {
        return 0u;
    }
    if (msr == MSR_X2APIC_SELF_IPI) {
        BYTE vec = (BYTE)(value & 0xFFu);
        lapic_raise_vector_internal(s, vec, 0u);
        lapic_push_ipi(s, s->apic_id, 0u, APIC_DELIVERY_FIXED, vec, APIC_SHORTHAND_SELF);
        return 1u;
    }
    if (msr == 0x830u) {
        DWORD lo = (DWORD)(value & 0xFFFFFFFFu);
        DWORD dest = (DWORD)(value >> 32);
        BYTE vector = (BYTE)(lo & 0xFFu);
        BYTE delmod = (BYTE)((lo >> 8) & 7u);
        BYTE dest_mode = (BYTE)((lo >> 11) & 1u);
        BYTE shorthand = (BYTE)((lo >> 18) & 3u);
        DWORD deassert = (delmod == APIC_DELIVERY_INIT && (((lo >> 14) & 3u) == 2u));
        s->x2apic_icr_dest = dest;
        s->icr_hi = (dest & 0xFFu) << 24;
        s->icr_lo = lo & ~ICR_DELIVERY_STATUS;
        if (!deassert) {
            lapic_push_ipi(s, dest, dest_mode, delmod, vector, shorthand);
        }
        return 1u;
    }
    if (msr == 0x80Eu || msr == 0x831u) {
        /* Invalid MSRs in x2APIC mode. */
        return 0u;
    }
    reg = (msr - MSR_X2APIC_BASE) << 4;
    lapic_write_reg(s, reg, (DWORD)(value & 0xFFFFFFFFu));
    return 1u;
}

/* Interrupt delivery, priority, acknowledge, and EOI FSM */

WASM_EXPORT void lapic_set_cr8(DWORD idx, BYTE cr8) {
    LocalApicState *s;
    ensure_init();
    s = lapic_ptr(idx);
    s->cr8 = (BYTE)(cr8 & 0x0Fu);
    s->tpr = (DWORD)(cr8 & 0x0Fu) << 4;
}

WASM_EXPORT BYTE lapic_get_cr8(DWORD idx) {
    ensure_init();
    return (BYTE)((lapic_ptr(idx)->tpr >> 4) & 0x0Fu);
}

WASM_EXPORT DWORD lapic_get_ppr(DWORD idx) {
    ensure_init();
    return lapic_compute_ppr(lapic_ptr(idx));
}

WASM_EXPORT DWORD lapic_matches_logical(DWORD idx, BYTE dest) {
    LocalApicState *s;
    BYTE logical_id;
    ensure_init();
    s = lapic_ptr(idx);
    if (s->x2apic_enabled != 0u) {
        DWORD cluster_id = (s->ldr >> 16) & 0xFFFFu;
        DWORD dest_cluster = ((DWORD)dest >> 4) & 0x0Fu;
        return (cluster_id == dest_cluster && ((s->ldr & (DWORD)(dest & 0x0Fu)) != 0u)) ? 1u : 0u;
    }
    logical_id = (BYTE)(s->ldr >> 24);
    if ((s->dfr >> 28) == 0u) {
        /* Cluster model */
        if ((logical_id >> 4) == (dest >> 4) && (((logical_id & 0x0Fu) & (dest & 0x0Fu)) != 0u)) {
            return 1u;
        }
        return 0u;
    }
    /* Flat model */
    return ((logical_id & dest) != 0u) ? 1u : 0u;
}

WASM_EXPORT void lapic_raise_vector(DWORD idx, BYTE vector, BYTE level_triggered) {
    ensure_init();
    lapic_raise_vector_internal(lapic_ptr(idx), vector, level_triggered);
}

WASM_EXPORT INT32 lapic_get_pending_vector(DWORD idx) {
    LocalApicState *s;
    INT32 vec;
    INT32 highest_isr;
    DWORD isr_pri;
    DWORD tpr_pri;
    DWORD min_pri;
    ensure_init();
    s = lapic_ptr(idx);
    if ((s->svr & 0x100u) == 0u) {
        return -1;
    }
    vec = find_highest_vector(s->irr);
    if (vec < 16) {
        return -1;
    }
    highest_isr = find_highest_vector(s->isr);
    isr_pri = (highest_isr >= 16) ? ((DWORD)highest_isr >> 4) : 0u;
    tpr_pri = lapic_effective_tpr_class(s);
    min_pri = (tpr_pri > isr_pri) ? tpr_pri : isr_pri;
    if (((DWORD)vec >> 4) <= min_pri) {
        return -1;
    }
    return vec;
}

WASM_EXPORT DWORD lapic_has_pending(DWORD idx) {
    return (lapic_get_pending_vector(idx) >= 16) ? 1u : 0u;
}

WASM_EXPORT DWORD lapic_acknowledge_vector(DWORD idx, BYTE vector) {
    LocalApicState *s;
    DWORD ridx;
    DWORD mask;
    ensure_init();
    if (vector < 16u) {
        return 0u;
    }
    s = lapic_ptr(idx);
    ridx = (DWORD)vector >> 5;
    mask = 1u << ((DWORD)vector & 31u);
    if ((s->irr[ridx] & mask) == 0u) {
        return 0u;
    }
    s->irr[ridx] &= ~mask;
    s->isr[ridx] |= mask;
    s->stat_irqs_accepted++;
    return 1u;
}

WASM_EXPORT INT32 lapic_take_pending_vector(DWORD idx) {
    INT32 vec = lapic_get_pending_vector(idx);
    if (vec < 16) {
        return -1;
    }
    lapic_acknowledge_vector(idx, (BYTE)vec);
    return vec;
}

WASM_EXPORT INT32 lapic_eoi(DWORD idx) {
    LocalApicState *s;
    INT32 vec;
    ensure_init();
    s = lapic_ptr(idx);
    vec = lapic_clear_highest_isr(s);
    if (vec >= 0) {
        lapic_push_eoi(s, (BYTE)vec);
    }
    return vec;
}

/* Timer advance (one-shot mode 0, periodic mode 1) and TSC-deadline check (mode 2). */

WASM_EXPORT DWORD lapic_timer_divisor(DWORD idx) {
    ensure_init();
    return 1u << lapic_timer_divisor_shift(lapic_ptr(idx));
}

WASM_EXPORT DWORD lapic_timer_tick(DWORD idx, DWORD cycles) {
    LocalApicState *s;
    DWORD mode;
    DWORD shift;
    DWORD div;
    QWORD total;
    QWORD ticks;
    DWORD cur;
    DWORD fired = 0u;
    ensure_init();
    s = lapic_ptr(idx);
    if (cycles == 0u || s->timer_initial_count == 0u) {
        return 0u;
    }
    mode = (s->lvt_timer >> LVT_TIMER_MODE_SHIFT) & 3u;
    if (mode > LVT_TIMER_PERIODIC) {
        return 0u;
    }
    if (s->timer_current_count == 0u) {
        if (mode != LVT_TIMER_PERIODIC) {
            return 0u;
        }
        s->timer_current_count = s->timer_initial_count;
    }
    shift = lapic_timer_divisor_shift(s);
    div = 1u << shift;
    total = (QWORD)s->timer_cycle_accum + (QWORD)cycles;
    ticks = total >> shift;
    s->timer_cycle_accum = (DWORD)(total & (QWORD)(div - 1u));
    if (ticks == 0u) {
        return 0u;
    }
    cur = s->timer_current_count;
    if (ticks < (QWORD)cur) {
        s->timer_current_count = cur - (DWORD)ticks;
        return 0u;
    }
    if ((s->lvt_timer & LVT_MASKED) == 0u) {
        lapic_raise_vector_internal(s, (BYTE)(s->lvt_timer & 0xFFu), 0u);
        s->stat_timer_fires++;
        fired = 1u;
    }
    if (mode == LVT_TIMER_PERIODIC) {
        QWORD rem = ticks - (QWORD)cur;
        DWORD mod = (DWORD)(rem % (QWORD)s->timer_initial_count);
        s->timer_current_count = s->timer_initial_count - mod;
    } else {
        s->timer_current_count = 0u;
        s->timer_cycle_accum = 0u;
    }
    return fired;
}

WASM_EXPORT DWORD lapic_check_tsc_deadline(DWORD idx, QWORD current_tsc) {
    LocalApicState *s;
    ensure_init();
    s = lapic_ptr(idx);
    if (((s->lvt_timer >> LVT_TIMER_MODE_SHIFT) & 3u) != LVT_TIMER_TSC_DEADLINE) {
        return 0u;
    }
    if (s->tsc_deadline == 0u || current_tsc < s->tsc_deadline) {
        return 0u;
    }
    s->tsc_deadline = 0u;
    if ((s->lvt_timer & LVT_MASKED) == 0u) {
        lapic_raise_vector_internal(s, (BYTE)(s->lvt_timer & 0xFFu), 0u);
        s->stat_timer_fires++;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT DWORD lapic_next_timer_deadline_cycles(DWORD idx) {
    LocalApicState *s;
    DWORD mode;
    DWORD cur;
    DWORD div;
    QWORD rem;
    ensure_init();
    s = lapic_ptr(idx);
    mode = (s->lvt_timer >> LVT_TIMER_MODE_SHIFT) & 3u;
    if (mode > LVT_TIMER_PERIODIC || (s->lvt_timer & LVT_MASKED) != 0u) {
        return 0u;
    }
    if (s->timer_initial_count == 0u || (s->timer_current_count == 0u && mode != LVT_TIMER_PERIODIC)) {
        return 0u;
    }
    cur = (s->timer_current_count == 0u) ? s->timer_initial_count : s->timer_current_count;
    div = 1u << lapic_timer_divisor_shift(s);
    rem = (QWORD)cur * (QWORD)div;
    if (rem <= (QWORD)s->timer_cycle_accum) {
        return 1u;
    }
    rem -= (QWORD)s->timer_cycle_accum;
    return (rem > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)rem;
}

/* Queue drainers and stats */

WASM_EXPORT DWORD lapic_ipi_pending(DWORD idx) {
    ensure_init();
    return lapic_ptr(idx)->ipi_count;
}

WASM_EXPORT DWORD lapic_pop_ipi(DWORD idx) {
    LocalApicState *s;
    LapicIpi slot;
    ensure_init();
    s = lapic_ptr(idx);
    if (s->ipi_count == 0u) {
        return 0u;
    }
    slot = s->ipi_q[s->ipi_head];
    s->ipi_head = (s->ipi_head + 1u) % LAPIC_IPI_QUEUE_CAP;
    s->ipi_count--;
    g_last_ipi_packed =
        ((DWORD)slot.vector) |
        ((DWORD)slot.delivery_mode << 8) |
        ((DWORD)slot.dest_mode << 11) |
        ((DWORD)slot.shorthand << 18) |
        ((slot.dest & 0xFFu) << 24);
    return g_last_ipi_packed;
}

WASM_EXPORT DWORD lapic_last_ipi(void) {
    return g_last_ipi_packed;
}

WASM_EXPORT DWORD lapic_eoi_pending(DWORD idx) {
    ensure_init();
    return lapic_ptr(idx)->eoi_count;
}

WASM_EXPORT INT32 lapic_pop_eoi(DWORD idx) {
    LocalApicState *s;
    BYTE vec;
    ensure_init();
    s = lapic_ptr(idx);
    if (s->eoi_count == 0u) {
        return -1;
    }
    vec = s->eoi_q[s->eoi_head];
    s->eoi_head = (s->eoi_head + 1u) % LAPIC_EOI_QUEUE_CAP;
    s->eoi_count--;
    return (INT32)vec;
}

WASM_EXPORT DWORD lapic_get_stat(DWORD idx, DWORD which) {
    LocalApicState *s;
    ensure_init();
    s = lapic_ptr(idx);
    switch (which) {
        case 0u: return s->stat_irqs_raised;
        case 1u: return s->stat_irqs_accepted;
        case 2u: return s->stat_eois;
        case 3u: return s->stat_timer_fires;
        case 4u: return s->stat_ipis_sent;
        default: return 0u;
    }
}

/* ---- Exported I/O APIC API ---- */

WASM_EXPORT void ioapic_reset(DWORD id) {
    ensure_init();
    ioapic_reset_state(&g_ioapic, id);
}

WASM_EXPORT DWORD ioapic_read32(DWORD offset) {
    DWORD reg = offset & 0xFF0u;
    ensure_init();
    if (reg == IOAPIC_MMIO_REGSEL) {
        return g_ioapic.reg_sel & 0xFFu;
    }
    if (reg == IOAPIC_MMIO_WIN) {
        return ioapic_read_indirect(&g_ioapic, g_ioapic.reg_sel);
    }
    return 0u;
}

WASM_EXPORT void ioapic_write32(DWORD offset, DWORD value) {
    DWORD reg = offset & 0xFF0u;
    ensure_init();
    if (reg == IOAPIC_MMIO_REGSEL) {
        g_ioapic.reg_sel = value & 0xFFu;
    } else if (reg == IOAPIC_MMIO_WIN) {
        ioapic_write_indirect(&g_ioapic, g_ioapic.reg_sel, value);
    }
}

WASM_EXPORT DWORD ioapic_read_indirect_reg(BYTE sel) {
    ensure_init();
    return ioapic_read_indirect(&g_ioapic, (DWORD)sel);
}

WASM_EXPORT void ioapic_write_indirect_reg(BYTE sel, DWORD value) {
    ensure_init();
    ioapic_write_indirect(&g_ioapic, (DWORD)sel, value);
}

WASM_EXPORT QWORD ioapic_get_redir(BYTE gsi) {
    ensure_init();
    if (gsi >= IOAPIC_ENTRIES) {
        return 0u;
    }
    return ((QWORD)g_ioapic.redir_hi[gsi] << 32) | (QWORD)g_ioapic.redir_lo[gsi];
}

WASM_EXPORT void ioapic_set_redir(BYTE gsi, QWORD entry) {
    ensure_init();
    if (gsi >= IOAPIC_ENTRIES) {
        return;
    }
    ioapic_write_indirect(&g_ioapic, IOAPIC_IND_REDTBL_BASE + ((DWORD)gsi * 2u) + 1u, (DWORD)(entry >> 32));
    ioapic_write_indirect(&g_ioapic, IOAPIC_IND_REDTBL_BASE + ((DWORD)gsi * 2u), (DWORD)(entry & 0xFFFFFFFFu));
}

WASM_EXPORT DWORD ioapic_is_level_triggered(BYTE gsi) {
    ensure_init();
    if (gsi >= IOAPIC_ENTRIES) {
        return 0u;
    }
    return ((g_ioapic.redir_lo[gsi] & IOAPIC_REDIR_TRIGGER_BIT) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD ioapic_get_irq_line_state(void) {
    ensure_init();
    return g_ioapic.irq_line_state;
}

WASM_EXPORT DWORD ioapic_get_remote_irr(void) {
    ensure_init();
    return g_ioapic.remote_irr;
}

WASM_EXPORT DWORD ioapic_set_irq_level(BYTE gsi, BYTE high) {
    DWORD bit;
    DWORD was_high;
    DWORD lo;
    ensure_init();
    if (gsi >= IOAPIC_ENTRIES) {
        return 0u;
    }
    bit = 1u << (DWORD)gsi;
    was_high = ((g_ioapic.irq_line_state & bit) != 0u) ? 1u : 0u;
    if (high == 0u) {
        g_ioapic.irq_line_state &= ~bit;
        return 0u;
    }
    g_ioapic.irq_line_state |= bit;
    lo = g_ioapic.redir_lo[gsi];
    if ((lo & IOAPIC_REDIR_MASK_BIT) != 0u) {
        g_ioapic.stat_masked_drops++;
        return 0u;
    }
    if ((lo & IOAPIC_REDIR_TRIGGER_BIT) == 0u) {
        /* Edge-triggered: only deliver on low-to-high transition. */
        if (was_high != 0u) {
            return 0u;
        }
        ioapic_push_delivery(&g_ioapic, (DWORD)gsi);
        return 1u;
    }
    /* Level-triggered: Remote IRR blocks redelivery until EOI. */
    if ((g_ioapic.remote_irr & bit) != 0u) {
        return 0u;
    }
    g_ioapic.remote_irr |= bit;
    g_ioapic.redir_lo[gsi] |= IOAPIC_REDIR_REMOTE_IRR_BIT;
    ioapic_push_delivery(&g_ioapic, (DWORD)gsi);
    return 1u;
}

WASM_EXPORT DWORD ioapic_raise_irq(BYTE gsi) {
    return ioapic_set_irq_level(gsi, 1u);
}

WASM_EXPORT void ioapic_lower_irq(BYTE gsi) {
    ioapic_set_irq_level(gsi, 0u);
}

WASM_EXPORT void ioapic_handle_eoi(BYTE vector) {
    ensure_init();
    ioapic_do_handle_eoi(&g_ioapic, vector);
}

WASM_EXPORT DWORD ioapic_delivery_pending(void) {
    ensure_init();
    return g_ioapic.del_count;
}

WASM_EXPORT DWORD ioapic_pop_delivery(void) {
    IoApicDelivery slot;
    ensure_init();
    if (g_ioapic.del_count == 0u) {
        return 0u;
    }
    slot = g_ioapic.del_q[g_ioapic.del_head];
    g_ioapic.del_head = (g_ioapic.del_head + 1u) % IOAPIC_DELIVERY_QUEUE_CAP;
    g_ioapic.del_count--;
    g_last_delivery_packed =
        ((DWORD)slot.vector) |
        ((DWORD)slot.delivery_mode << 8) |
        ((DWORD)slot.dest_mode << 11) |
        ((DWORD)slot.polarity << 13) |
        ((DWORD)slot.level << 15) |
        ((DWORD)slot.gsi << 16) |
        ((DWORD)slot.dest << 24);
    g_last_delivery_hi = ((DWORD)slot.dest << 24);
    return g_last_delivery_packed;
}

WASM_EXPORT DWORD ioapic_last_delivery(void) {
    return g_last_delivery_packed;
}

WASM_EXPORT DWORD ioapic_last_delivery_hi(void) {
    return g_last_delivery_hi;
}

/*
 * Combined GSI assert + route helper: raises the GSI on the I/O APIC, drains
 * any resulting deliveries, and raises matching vectors on target Local APICs.
 * Returns the number of target LAPIC vector raises performed.
 */
WASM_EXPORT DWORD apic_assert_gsi_and_route(BYTE gsi, BYTE high) {
    DWORD routed = 0u;
    ensure_init();
    ioapic_set_irq_level(gsi, high);
    while (g_ioapic.del_count > 0u) {
        IoApicDelivery slot = g_ioapic.del_q[g_ioapic.del_head];
        DWORD i;
        g_ioapic.del_head = (g_ioapic.del_head + 1u) % IOAPIC_DELIVERY_QUEUE_CAP;
        g_ioapic.del_count--;
        for (i = 0u; i < LAPIC_MAX_INSTANCES; i++) {
            LocalApicState *s = &g_lapic[i];
            if ((s->svr & 0x100u) == 0u) {
                continue;
            }
            if (slot.dest_mode == 0u) {
                /* Physical destination mode (0xFF broadcasts to all enabled APICs). */
                if (slot.dest == 0xFFu || (s->apic_id & 0xFFu) == (DWORD)slot.dest) {
                    lapic_raise_vector_internal(s, slot.vector, slot.level);
                    routed++;
                }
            } else {
                /* Logical destination mode. */
                if (lapic_matches_logical(i, slot.dest) != 0u) {
                    lapic_raise_vector_internal(s, slot.vector, slot.level);
                    routed++;
                }
            }
        }
    }
    return routed;
}

/* Combined EOI helper: clears highest ISR on LAPIC and notifies I/O APIC. */
WASM_EXPORT INT32 apic_eoi_and_notify(DWORD idx) {
    INT32 vec;
    ensure_init();
    vec = lapic_eoi(idx);
    if (vec >= 0) {
        ioapic_do_handle_eoi(&g_ioapic, (BYTE)vec);
    }
    return vec;
}

WASM_EXPORT DWORD ioapic_get_stat(DWORD which) {
    ensure_init();
    switch (which) {
        case 0u: return g_ioapic.stat_deliveries;
        case 1u: return g_ioapic.stat_eoi_redeliveries;
        case 2u: return g_ioapic.stat_masked_drops;
        default: return 0u;
    }
}
