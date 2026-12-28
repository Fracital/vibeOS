/*
 * Standalone freestanding wasm32 IA-PC HPET and ACPI PM Timer state machines.
 *
 * Implements real hardware timer logic matching the IA-PC HPET specification
 * (default 14.31818 MHz / 69,841,279 fs period, configurable for 10 MHz) and
 * the ACPI Power Management Timer (3.579545 MHz, 24-bit or 32-bit counter).
 *
 * Origins:
 *   - rust/crates/vibe-dev/src/hpet.rs (MMIO layout, comparator state machine)
 *   - rust/crates/vibe-dev/src/acpi.rs (ACPI PM timer 3,579,545 Hz, TMR_STS)
 *   - IA-PC HPET Specification Rev 1.0a (14.31818 MHz XT clock, FSB/legacy)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp and no 128-bit compiler-rt division imports.
 *   - All 8-bit ABI parameters and outputs use uint8_t (BYTE), never signed char.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;

/* ---- Error codes ---- */

#define HPET_PM_OK              0
#define HPET_PM_ERR_INDEX       (-1)
#define HPET_PM_ERR_PARAM       (-2)

/* ---- IA-PC HPET constants ---- */

#define HPET_BASE_ADDR          0xFED00000ULL
#define HPET_MMIO_SIZE          0x1000u
#define HPET_NUM_TIMERS         3u
#define HPET_VENDOR_ID_INTEL    0x8086u
#define HPET_REV_ID             0x01u

/* 14,318,180 Hz -> floor(1e15 / 14,318,180) = 69,841,279 fs */
#define HPET_FREQ_14MHZ_HZ      14318180ULL
#define HPET_PERIOD_14MHZ_FS    69841279u
/* 10,000,000 Hz (vibe-dev src/dos/hpet.ts default) -> 100,000,000 fs */
#define HPET_FREQ_10MHZ_HZ      10000000ULL
#define HPET_PERIOD_10MHZ_FS    100000000u
#define HPET_FS_PER_SEC         1000000000000000ULL
#define HPET_FS_PER_NS          1000000ULL
#define HPET_NS_PER_SEC         1000000000ULL

/* GCAP_ID register layout */
#define HPET_GCAP_COUNT_SIZE_CAP (1u << 13)
#define HPET_GCAP_LEG_RT_CAP     (1u << 15)
#define HPET_GCAP_LO_VALUE       ((HPET_VENDOR_ID_INTEL << 16) | \
                                  HPET_GCAP_LEG_RT_CAP | \
                                  HPET_GCAP_COUNT_SIZE_CAP | \
                                  ((HPET_NUM_TIMERS - 1u) << 8) | \
                                  HPET_REV_ID)

/* GEN_CONF register bits (0x010) */
#define HPET_GEN_ENABLE         (1u << 0)
#define HPET_GEN_LEGACY         (1u << 1)
#define HPET_GEN_WRITABLE       (HPET_GEN_ENABLE | HPET_GEN_LEGACY)

/* Timer Tn_CONF_CAP bits */
#define HPET_TN_LEVEL           (1u << 1)
#define HPET_TN_INT_ENB         (1u << 2)
#define HPET_TN_PERIODIC        (1u << 3)
#define HPET_TN_PER_INT_CAP     (1u << 4)
#define HPET_TN_SIZE_CAP        (1u << 5)
#define HPET_TN_VAL_SET         (1u << 6)
#define HPET_TN_32MODE          (1u << 8)
#define HPET_TN_ROUTE_SHIFT     9u
#define HPET_TN_ROUTE_MASK      (0x1Fu << HPET_TN_ROUTE_SHIFT)
#define HPET_TN_FSB_EN          (1u << 14)
#define HPET_TN_FSB_INT_DEL_CAP (1u << 15)
#define HPET_TN_CONF_RO         (HPET_TN_PER_INT_CAP | HPET_TN_SIZE_CAP)
#define HPET_TN_CONF_WRITABLE   (HPET_TN_LEVEL | HPET_TN_INT_ENB | \
                                 HPET_TN_PERIODIC | HPET_TN_VAL_SET | \
                                 HPET_TN_32MODE | HPET_TN_ROUTE_MASK | \
                                 HPET_TN_FSB_EN)

/* Allowed IOAPIC IRQ routing bitmap: IRQs 2, 8, 10, 11 */
#define HPET_IRQ_ROUTE_CAP      ((1u << 2) | (1u << 8) | (1u << 10) | (1u << 11))

/* MMIO register offsets */
#define HPET_REG_GCAP_LO        0x000u
#define HPET_REG_GCAP_HI        0x004u
#define HPET_REG_GEN_CONF_LO    0x010u
#define HPET_REG_GEN_CONF_HI    0x014u
#define HPET_REG_INT_STS_LO     0x020u
#define HPET_REG_INT_STS_HI     0x024u
#define HPET_REG_MAIN_CNT_LO    0x0F0u
#define HPET_REG_MAIN_CNT_HI    0x0F4u
#define HPET_REG_TIM0           0x100u
#define HPET_TIM_STRIDE         0x020u

#define HPET_MASK32             0xFFFFFFFFULL
#define HPET_HI32               0xFFFFFFFF00000000ULL
#define HPET_MAX_PERIODIC_FIRES 64u
#define HPET_MAX_IRQ_QUEUE      64u

/* ---- ACPI PM Timer constants ---- */

#define PM_TMR_FREQ_HZ          3579545ULL
#define PM_TMR_MASK24           0x00FFFFFFu
#define PM_TMR_MASK32           0xFFFFFFFFu
#define PM_TMR_MSB24            0x00800000u
#define PM_TMR_MSB32            0x80000000u
#define PM_TMR_IO_PORT          0x0608u

/* ---- Internal pure 128-bit arithmetic (zero compiler-rt imports) ---- */

typedef struct {
    QWORD lo;
    QWORD hi;
} U128;

INTERNAL U128 mul_u64_u64(QWORD a, QWORD b) {
    QWORD a_lo = a & 0xFFFFFFFFULL;
    QWORD a_hi = a >> 32;
    QWORD b_lo = b & 0xFFFFFFFFULL;
    QWORD b_hi = b >> 32;

    QWORD p0 = a_lo * b_lo;
    QWORD p1 = a_lo * b_hi;
    QWORD p2 = a_hi * b_lo;
    QWORD p3 = a_hi * b_hi;

    QWORD mid1 = p1 & 0xFFFFFFFFULL;
    QWORD mid2 = p2 & 0xFFFFFFFFULL;
    QWORD carry_mid = (p0 >> 32) + mid1 + mid2;

    U128 out;
    out.lo = (p0 & 0xFFFFFFFFULL) | (carry_mid << 32);
    out.hi = p3 + (p1 >> 32) + (p2 >> 32) + (carry_mid >> 32);
    return out;
}

/*
 * Divides 128-bit dividend n by 64-bit divisor d using binary restoring
 * division. Returns quotient (clamped to UINT64_MAX on overflow) and writes
 * remainder to *rem_out if non-null. Avoids emitting __udivti3.
 */
INTERNAL QWORD div_u128_u64(U128 n, QWORD d, QWORD *rem_out) {
    QWORD q = 0;
    QWORD r = 0;
    DWORD i;

    if (d == 0) {
        if (rem_out) {
            *rem_out = 0;
        }
        return 0;
    }

    if (n.hi >= d) {
        if (rem_out) {
            *rem_out = 0;
        }
        return 0xFFFFFFFFFFFFFFFFULL;
    }

    r = n.hi;
    for (i = 0; i < 64u; i++) {
        QWORD bit = (n.lo >> (63u - i)) & 1ULL;
        DWORD r_hi_bit = (DWORD)(r >> 63);
        r = (r << 1) | bit;
        if (r_hi_bit || r >= d) {
            r -= d;
            q |= (1ULL << (63u - i));
        }
    }

    if (rem_out) {
        *rem_out = r;
    }
    return q;
}

/* Computes floor((a * b) / d) with remainder output. */
INTERNAL QWORD mul_div_u64(QWORD a, QWORD b, QWORD d, QWORD *rem_out) {
    U128 prod = mul_u64_u64(a, b);
    return div_u128_u64(prod, d, rem_out);
}

/* ---- HPET state ---- */

typedef struct {
    DWORD config;
    QWORD comparator;
    QWORD period;
    QWORD fsb_route;
    BYTE  val_set_pending_lo;
    BYTE  pad[7];
    DWORD fire_count;
    DWORD reserved;
} HpetTimer;

typedef struct {
    DWORD gcap_lo;
    DWORD period_fs;
    DWORD gen_conf;
    DWORD int_status;
    QWORD main_counter;
    /* Fractional femtosecond remainder (< period_fs) carried across ticks */
    QWORD fs_remainder;
    /* Optional nanoseconds added on each MAIN_CNT low read (0 = disabled) */
    QWORD read_tick_ns;
    /* Pending IRQ ring buffer for host consumption */
    BYTE  irq_queue[HPET_MAX_IRQ_QUEUE];
    DWORD irq_head;
    DWORD irq_tail;
    DWORD irq_count;
    DWORD irq_dropped;
    DWORD total_fires;
    HpetTimer timers[HPET_NUM_TIMERS];
} HpetState;

/* ---- ACPI PM Timer state ---- */

typedef struct {
    QWORD freq_hz;
    QWORD ticks;
    QWORD sub_ns_rem;
    QWORD read_tick_ns;
    DWORD last_raw;
    DWORD overflow_count;
    BYTE  is_32bit;
    BYTE  tmr_sts;
    BYTE  pad[6];
} PmTimerState;

static HpetState g_hpet;
static PmTimerState g_pmtimer;
static BYTE g_initialized;

INTERNAL void hpet_reset_internal(DWORD period_fs) {
    DWORD i;
    volatile BYTE *p = (volatile BYTE *)&g_hpet;
    for (i = 0; i < (DWORD)sizeof(g_hpet); i++) {
        p[i] = 0;
    }
    if (period_fs == 0) {
        period_fs = HPET_PERIOD_14MHZ_FS;
    }
    g_hpet.gcap_lo = HPET_GCAP_LO_VALUE;
    g_hpet.period_fs = period_fs;
    for (i = 0; i < HPET_NUM_TIMERS; i++) {
        g_hpet.timers[i].config = HPET_TN_CONF_RO;
        g_hpet.timers[i].comparator = 0xFFFFFFFFFFFFFFFFULL;
        g_hpet.timers[i].period = 0;
        g_hpet.timers[i].fsb_route = 0;
        g_hpet.timers[i].val_set_pending_lo = 0;
        g_hpet.timers[i].fire_count = 0;
    }
}

INTERNAL void pmtimer_reset_internal(BYTE is_32bit) {
    DWORD i;
    volatile BYTE *p = (volatile BYTE *)&g_pmtimer;
    for (i = 0; i < (DWORD)sizeof(g_pmtimer); i++) {
        p[i] = 0;
    }
    g_pmtimer.freq_hz = PM_TMR_FREQ_HZ;
    g_pmtimer.is_32bit = is_32bit ? 1u : 0u;
}

INTERNAL void ensure_init(void) {
    if (!g_initialized) {
        hpet_reset_internal(HPET_PERIOD_14MHZ_FS);
        pmtimer_reset_internal(0u);
        g_initialized = 1u;
    }
}

INTERNAL void hpet_push_irq(BYTE gsi) {
    if (g_hpet.irq_count >= HPET_MAX_IRQ_QUEUE) {
        g_hpet.irq_dropped++;
        return;
    }
    g_hpet.irq_queue[g_hpet.irq_tail] = gsi;
    g_hpet.irq_tail = (g_hpet.irq_tail + 1u) % HPET_MAX_IRQ_QUEUE;
    g_hpet.irq_count++;
}

INTERNAL BYTE hpet_timer_gsi_internal(DWORD index) {
    if ((g_hpet.gen_conf & HPET_GEN_LEGACY) != 0) {
        if (index == 0u) {
            return 2u;
        }
        if (index == 1u) {
            return 8u;
        }
    }
    return (BYTE)((g_hpet.timers[index].config & HPET_TN_ROUTE_MASK) >> HPET_TN_ROUTE_SHIFT);
}

/*
 * Returns 1 if comparator `cmp` lies inside the half-open modular interval
 * (prev, prev + delta] under width mask `mask` (UINT32_MAX or UINT64_MAX).
 */
INTERNAL BYTE hpet_did_cross(QWORD prev, QWORD curr, QWORD cmp, QWORD delta, QWORD mask) {
    if (mask == HPET_MASK32 && delta > HPET_MASK32) {
        return 1u;
    }
    if (mask == 0xFFFFFFFFFFFFFFFFULL && delta == 0xFFFFFFFFFFFFFFFFULL) {
        return 1u;
    }
    if (curr > prev) {
        return (cmp > prev && cmp <= curr) ? 1u : 0u;
    }
    if (curr < prev) {
        return (cmp > prev || cmp <= curr) ? 1u : 0u;
    }
    return 0u;
}

INTERNAL void hpet_fire(DWORD index, BYTE level) {
    if (level) {
        g_hpet.int_status |= (1u << index);
    }
    g_hpet.timers[index].fire_count++;
    g_hpet.total_fires++;
    hpet_push_irq(hpet_timer_gsi_internal(index));
}

INTERNAL void hpet_update_timer(DWORD index, QWORD old_cnt, QWORD new_cnt, QWORD delta) {
    HpetTimer *t = &g_hpet.timers[index];
    BYTE is32 = (t->config & HPET_TN_32MODE) ? 1u : 0u;
    QWORD mask = is32 ? HPET_MASK32 : 0xFFFFFFFFFFFFFFFFULL;
    BYTE periodic = (t->config & HPET_TN_PERIODIC) ? 1u : 0u;
    BYTE enabled = (t->config & HPET_TN_INT_ENB) ? 1u : 0u;
    BYTE level = (t->config & HPET_TN_LEVEL) ? 1u : 0u;
    QWORD cmp = t->comparator & mask;
    QWORD prev = old_cnt & mask;
    QWORD curr = new_cnt & mask;
    QWORD period = t->period & mask;

    if (!hpet_did_cross(prev, curr, cmp, delta, mask)) {
        return;
    }

    if (!periodic || period == 0) {
        if (enabled) {
            hpet_fire(index, level);
        }
        return;
    }

    /* Distance from prev to cmp in (0, mask + 1] modulo width. */
    QWORD dist_m1 = (cmp - prev - 1ULL) & mask;
    QWORD remaining = 0;
    QWORD fires = 1ULL;

    if (delta > dist_m1) {
        remaining = delta - dist_m1 - 1ULL;
        fires = 1ULL + (remaining / period);
    }

    /* Advance comparator by fires * period modulo counter width. */
    QWORD advance = (fires * period) & mask;
    t->comparator = (cmp + advance) & mask;

    if (!enabled) {
        return;
    }

    DWORD capped = (fires > HPET_MAX_PERIODIC_FIRES) ? HPET_MAX_PERIODIC_FIRES : (DWORD)fires;
    DWORD k;
    for (k = 0; k < capped; k++) {
        hpet_fire(index, level);
    }
}

INTERNAL void hpet_write_config(HpetTimer *t, DWORD v) {
    DWORD next = (v & HPET_TN_CONF_WRITABLE) | HPET_TN_CONF_RO;
    t->config = next;
    if ((next & HPET_TN_VAL_SET) != 0) {
        t->val_set_pending_lo = 0u;
    }
    if ((next & HPET_TN_32MODE) != 0) {
        t->comparator &= HPET_MASK32;
        t->period &= HPET_MASK32;
    }
}

INTERNAL void hpet_write_cmp64(HpetTimer *t, QWORD main_counter, QWORD value) {
    BYTE is32 = (t->config & HPET_TN_32MODE) ? 1u : 0u;
    QWORD mask = is32 ? HPET_MASK32 : 0xFFFFFFFFFFFFFFFFULL;
    QWORD v = value & mask;

    if ((t->config & HPET_TN_PERIODIC) == 0) {
        t->comparator = v;
        t->config &= ~HPET_TN_VAL_SET;
        t->val_set_pending_lo = 0u;
        return;
    }
    if ((t->config & HPET_TN_VAL_SET) != 0) {
        t->comparator = v;
        t->period = v;
        t->config &= ~HPET_TN_VAL_SET;
        t->val_set_pending_lo = 0u;
    } else {
        t->period = v;
        if (t->comparator == 0xFFFFFFFFFFFFFFFFULL) {
            t->comparator = (main_counter + v) & mask;
        }
    }
}

INTERNAL void hpet_write_cmp_lo(HpetTimer *t, QWORD main_counter, DWORD value) {
    QWORD v = (QWORD)value;
    if ((t->config & HPET_TN_32MODE) != 0) {
        hpet_write_cmp64(t, main_counter, v);
        return;
    }
    if ((t->config & HPET_TN_PERIODIC) == 0) {
        t->comparator = (t->comparator & HPET_HI32) | v;
        t->config &= ~HPET_TN_VAL_SET;
        t->val_set_pending_lo = 0u;
        return;
    }
    if ((t->config & HPET_TN_VAL_SET) != 0) {
        if (!t->val_set_pending_lo) {
            t->comparator = (t->comparator & HPET_HI32) | v;
            t->period = (t->period & HPET_HI32) | v;
            t->val_set_pending_lo = 1u;
        } else {
            /* A second low write without the high half sets the period */
            t->config &= ~HPET_TN_VAL_SET;
            t->val_set_pending_lo = 0u;
            t->period = (t->period & HPET_HI32) | v;
        }
    } else {
        t->period = (t->period & HPET_HI32) | v;
    }
}

INTERNAL void hpet_write_cmp_hi(HpetTimer *t, DWORD value) {
    if ((t->config & HPET_TN_32MODE) != 0) {
        return;
    }
    QWORD v = ((QWORD)value) << 32;
    if ((t->config & HPET_TN_PERIODIC) == 0) {
        t->comparator = (t->comparator & HPET_MASK32) | v;
        t->config &= ~HPET_TN_VAL_SET;
        t->val_set_pending_lo = 0u;
        return;
    }
    if ((t->config & HPET_TN_VAL_SET) != 0) {
        t->comparator = (t->comparator & HPET_MASK32) | v;
        t->period = (t->period & HPET_MASK32) | v;
        t->config &= ~HPET_TN_VAL_SET;
        t->val_set_pending_lo = 0u;
    } else {
        t->period = (t->period & HPET_MASK32) | v;
    }
}

INTERNAL BYTE hpet_decode_timer_reg(DWORD off, DWORD *idx_out, DWORD *reg_out) {
    if (off < HPET_REG_TIM0) {
        return 0u;
    }
    DWORD rel = off - HPET_REG_TIM0;
    DWORD idx = rel / HPET_TIM_STRIDE;
    if (idx >= HPET_NUM_TIMERS) {
        return 0u;
    }
    *idx_out = idx;
    *reg_out = rel % HPET_TIM_STRIDE;
    return 1u;
}

INTERNAL QWORD hpet_advance_ticks_internal(QWORD ticks) {
    DWORD i;
    if ((g_hpet.gen_conf & HPET_GEN_ENABLE) == 0 || ticks == 0) {
        return 0;
    }
    QWORD old_cnt = g_hpet.main_counter;
    QWORD new_cnt = old_cnt + ticks;
    g_hpet.main_counter = new_cnt;
    for (i = 0; i < HPET_NUM_TIMERS; i++) {
        hpet_update_timer(i, old_cnt, new_cnt, ticks);
    }
    return ticks;
}

INTERNAL QWORD hpet_tick_ns_internal(QWORD delta_ns) {
    if ((g_hpet.gen_conf & HPET_GEN_ENABLE) == 0 || delta_ns == 0) {
        return 0;
    }
    QWORD period_fs = (QWORD)g_hpet.period_fs;
    /* total_fs = delta_ns * 1,000,000 + fs_remainder */
    U128 prod = mul_u64_u64(delta_ns, HPET_FS_PER_NS);
    QWORD lo = prod.lo + g_hpet.fs_remainder;
    if (lo < prod.lo) {
        prod.hi++;
    }
    prod.lo = lo;

    QWORD rem = 0;
    QWORD ticks = div_u128_u64(prod, period_fs, &rem);
    g_hpet.fs_remainder = rem;

    if (ticks == 0) {
        return 0;
    }
    return hpet_advance_ticks_internal(ticks);
}

/* ========================================================================= */
/*                          HPET Exported API                                */
/* ========================================================================= */

WASM_EXPORT void hpet_init(void) {
    hpet_reset_internal(HPET_PERIOD_14MHZ_FS);
    if (!g_initialized) {
        pmtimer_reset_internal(0u);
        g_initialized = 1u;
    }
}

WASM_EXPORT void hpet_reset(void) {
    ensure_init();
    hpet_reset_internal(g_hpet.period_fs);
}

WASM_EXPORT void hpet_reset_with_period_fs(DWORD period_fs) {
    hpet_reset_internal(period_fs);
    if (!g_initialized) {
        pmtimer_reset_internal(0u);
        g_initialized = 1u;
    }
}

WASM_EXPORT DWORD hpet_get_period_fs(void) {
    ensure_init();
    return g_hpet.period_fs;
}

WASM_EXPORT void hpet_set_read_tick_ns(QWORD ns) {
    ensure_init();
    g_hpet.read_tick_ns = ns;
}

WASM_EXPORT BYTE hpet_is_enabled(void) {
    ensure_init();
    return (g_hpet.gen_conf & HPET_GEN_ENABLE) ? 1u : 0u;
}

WASM_EXPORT BYTE hpet_is_legacy_route(void) {
    ensure_init();
    return (g_hpet.gen_conf & HPET_GEN_LEGACY) ? 1u : 0u;
}

WASM_EXPORT QWORD hpet_ns_to_ticks(QWORD ns, DWORD period_fs) {
    if (period_fs == 0) {
        ensure_init();
        period_fs = g_hpet.period_fs;
    }
    return mul_div_u64(ns, HPET_FS_PER_NS, (QWORD)period_fs, NULL);
}

WASM_EXPORT QWORD hpet_ticks_to_ns(QWORD ticks, DWORD period_fs) {
    if (period_fs == 0) {
        ensure_init();
        period_fs = g_hpet.period_fs;
    }
    return mul_div_u64(ticks, (QWORD)period_fs, HPET_FS_PER_NS, NULL);
}

WASM_EXPORT QWORD hpet_tick_ns(QWORD delta_ns) {
    ensure_init();
    return hpet_tick_ns_internal(delta_ns);
}

WASM_EXPORT QWORD hpet_advance_ticks(QWORD ticks) {
    ensure_init();
    return hpet_advance_ticks_internal(ticks);
}

WASM_EXPORT QWORD hpet_get_main_counter(void) {
    ensure_init();
    return g_hpet.main_counter;
}

WASM_EXPORT DWORD hpet_get_gen_conf(void) {
    ensure_init();
    return g_hpet.gen_conf;
}

WASM_EXPORT DWORD hpet_get_int_status(void) {
    ensure_init();
    return g_hpet.int_status;
}

WASM_EXPORT BYTE hpet_timer_gsi(DWORD index) {
    ensure_init();
    if (index >= HPET_NUM_TIMERS) {
        return 0u;
    }
    return hpet_timer_gsi_internal(index);
}

WASM_EXPORT DWORD hpet_get_timer_config(DWORD index) {
    ensure_init();
    if (index >= HPET_NUM_TIMERS) {
        return 0u;
    }
    return g_hpet.timers[index].config;
}

WASM_EXPORT QWORD hpet_get_timer_comparator(DWORD index) {
    ensure_init();
    if (index >= HPET_NUM_TIMERS) {
        return 0ULL;
    }
    return g_hpet.timers[index].comparator;
}

WASM_EXPORT QWORD hpet_get_timer_period(DWORD index) {
    ensure_init();
    if (index >= HPET_NUM_TIMERS) {
        return 0ULL;
    }
    return g_hpet.timers[index].period;
}

WASM_EXPORT QWORD hpet_get_timer_fsb_route(DWORD index) {
    ensure_init();
    if (index >= HPET_NUM_TIMERS) {
        return 0ULL;
    }
    return g_hpet.timers[index].fsb_route;
}

WASM_EXPORT DWORD hpet_get_timer_fire_count(DWORD index) {
    ensure_init();
    if (index >= HPET_NUM_TIMERS) {
        return 0u;
    }
    return g_hpet.timers[index].fire_count;
}

WASM_EXPORT DWORD hpet_get_total_fires(void) {
    ensure_init();
    return g_hpet.total_fires;
}

WASM_EXPORT DWORD hpet_irq_pending_count(void) {
    ensure_init();
    return g_hpet.irq_count;
}

WASM_EXPORT int32_t hpet_pop_irq(void) {
    ensure_init();
    if (g_hpet.irq_count == 0u) {
        return -1;
    }
    BYTE gsi = g_hpet.irq_queue[g_hpet.irq_head];
    g_hpet.irq_head = (g_hpet.irq_head + 1u) % HPET_MAX_IRQ_QUEUE;
    g_hpet.irq_count--;
    return (int32_t)gsi;
}

WASM_EXPORT DWORD hpet_get_irq_dropped(void) {
    ensure_init();
    return g_hpet.irq_dropped;
}

WASM_EXPORT void hpet_clear_irq_queue(void) {
    ensure_init();
    g_hpet.irq_head = 0u;
    g_hpet.irq_tail = 0u;
    g_hpet.irq_count = 0u;
    g_hpet.irq_dropped = 0u;
}

/*
 * Returns nanoseconds until the earliest interrupt-enabled comparator fires.
 * Returns UINT64_MAX if HPET is disabled or no timer has INT_ENB set.
 */
WASM_EXPORT QWORD hpet_next_deadline_ns(void) {
    DWORD i;
    BYTE found = 0u;
    QWORD best = 0xFFFFFFFFFFFFFFFFULL;

    ensure_init();
    if ((g_hpet.gen_conf & HPET_GEN_ENABLE) == 0) {
        return best;
    }

    QWORD period_fs = (QWORD)g_hpet.period_fs;
    for (i = 0; i < HPET_NUM_TIMERS; i++) {
        const HpetTimer *t = &g_hpet.timers[i];
        if ((t->config & HPET_TN_INT_ENB) == 0) {
            continue;
        }
        QWORD mask = (t->config & HPET_TN_32MODE) ? HPET_MASK32 : 0xFFFFFFFFFFFFFFFFULL;
        QWORD cmp = t->comparator & mask;
        QWORD curr = g_hpet.main_counter & mask;
        QWORD dist_m1 = (cmp - curr - 1ULL) & mask;
        QWORD dist = (dist_m1 == 0xFFFFFFFFFFFFFFFFULL) ? dist_m1 : (dist_m1 + 1ULL);

        U128 total_fs = mul_u64_u64(dist, period_fs);
        if (total_fs.hi == 0 && total_fs.lo > g_hpet.fs_remainder) {
            total_fs.lo -= g_hpet.fs_remainder;
        } else if (total_fs.hi > 0) {
            if (total_fs.lo < g_hpet.fs_remainder) {
                total_fs.hi--;
            }
            total_fs.lo -= g_hpet.fs_remainder;
        } else {
            total_fs.lo = period_fs;
        }

        /* Ceil(total_fs / 1e6) so deadlines do not fire early */
        QWORD rem = 0;
        QWORD ns = div_u128_u64(total_fs, HPET_FS_PER_NS, &rem);
        if (rem != 0 && ns != 0xFFFFFFFFFFFFFFFFULL) {
            ns++;
        }
        if (ns == 0) {
            ns = 1ULL;
        }
        if (!found || ns < best) {
            best = ns;
            found = 1u;
        }
    }
    return best;
}

WASM_EXPORT DWORD hpet_read32(DWORD offset) {
    DWORD off = offset & 0xFFCu;
    DWORD idx = 0;
    DWORD reg = 0;

    ensure_init();
    switch (off) {
        case HPET_REG_GCAP_LO:
            return g_hpet.gcap_lo;
        case HPET_REG_GCAP_HI:
            return g_hpet.period_fs;
        case HPET_REG_GEN_CONF_LO:
            return g_hpet.gen_conf;
        case HPET_REG_GEN_CONF_HI:
        case HPET_REG_INT_STS_HI:
            return 0u;
        case HPET_REG_INT_STS_LO:
            return g_hpet.int_status;
        case HPET_REG_MAIN_CNT_LO:
            if (g_hpet.read_tick_ns != 0 && (g_hpet.gen_conf & HPET_GEN_ENABLE) != 0) {
                hpet_tick_ns_internal(g_hpet.read_tick_ns);
            }
            return (DWORD)(g_hpet.main_counter & HPET_MASK32);
        case HPET_REG_MAIN_CNT_HI:
            return (DWORD)(g_hpet.main_counter >> 32);
        default:
            break;
    }

    if (!hpet_decode_timer_reg(off, &idx, &reg)) {
        return 0u;
    }
    const HpetTimer *t = &g_hpet.timers[idx];
    switch (reg) {
        case 0x00u: return t->config;
        case 0x04u: return HPET_IRQ_ROUTE_CAP;
        case 0x08u: return (DWORD)(t->comparator & HPET_MASK32);
        case 0x0Cu: return (DWORD)(t->comparator >> 32);
        case 0x10u: return (DWORD)(t->fsb_route & HPET_MASK32);
        case 0x14u: return (DWORD)(t->fsb_route >> 32);
        default:    return 0u;
    }
}

WASM_EXPORT void hpet_write32(DWORD offset, DWORD value) {
    DWORD off = offset & 0xFFCu;
    DWORD idx = 0;
    DWORD reg = 0;

    ensure_init();
    switch (off) {
        case HPET_REG_GEN_CONF_LO:
            g_hpet.gen_conf = value & HPET_GEN_WRITABLE;
            return;
        case HPET_REG_INT_STS_LO:
            /* Write-1-to-clear */
            g_hpet.int_status &= ~value;
            return;
        case HPET_REG_MAIN_CNT_LO:
            g_hpet.main_counter = (g_hpet.main_counter & HPET_HI32) | (QWORD)value;
            return;
        case HPET_REG_MAIN_CNT_HI:
            g_hpet.main_counter = (g_hpet.main_counter & HPET_MASK32) | (((QWORD)value) << 32);
            return;
        default:
            break;
    }

    if (!hpet_decode_timer_reg(off, &idx, &reg)) {
        return;
    }
    HpetTimer *t = &g_hpet.timers[idx];
    switch (reg) {
        case 0x00u:
            hpet_write_config(t, value);
            break;
        case 0x08u:
            hpet_write_cmp_lo(t, g_hpet.main_counter, value);
            break;
        case 0x0Cu:
            hpet_write_cmp_hi(t, value);
            break;
        case 0x10u:
            t->fsb_route = (t->fsb_route & HPET_HI32) | (QWORD)value;
            break;
        case 0x14u:
            t->fsb_route = (t->fsb_route & HPET_MASK32) | (((QWORD)value) << 32);
            break;
        default:
            break;
    }
}

WASM_EXPORT QWORD hpet_read64(DWORD offset) {
    DWORD off = offset & 0xFFFu;
    QWORD lo = (QWORD)hpet_read32(off);
    QWORD hi = (QWORD)hpet_read32(off + 4u);
    return lo | (hi << 32);
}

WASM_EXPORT void hpet_write64(DWORD offset, QWORD value) {
    DWORD off = offset & 0xFFFu;
    DWORD idx = 0;
    DWORD reg = 0;

    ensure_init();
    switch (off) {
        case HPET_REG_GEN_CONF_LO:
        case HPET_REG_INT_STS_LO:
            hpet_write32(off, (DWORD)(value & HPET_MASK32));
            return;
        case HPET_REG_MAIN_CNT_LO:
            g_hpet.main_counter = value;
            return;
        default:
            break;
    }

    if (!hpet_decode_timer_reg(off, &idx, &reg)) {
        return;
    }
    HpetTimer *t = &g_hpet.timers[idx];
    switch (reg) {
        case 0x00u:
            hpet_write_config(t, (DWORD)(value & HPET_MASK32));
            break;
        case 0x08u:
            hpet_write_cmp64(t, g_hpet.main_counter, value);
            break;
        case 0x10u:
            t->fsb_route = value;
            break;
        default:
            break;
    }
}

WASM_EXPORT DWORD hpet_read_sized(DWORD offset, BYTE size) {
    DWORD cur;
    if (size == 1u) {
        cur = hpet_read32(offset & ~3u);
        return (cur >> ((offset & 3u) * 8u)) & 0xFFu;
    }
    if (size == 2u) {
        cur = hpet_read32(offset & ~3u);
        return (cur >> ((offset & 2u) * 8u)) & 0xFFFFu;
    }
    return hpet_read32(offset);
}

WASM_EXPORT void hpet_write_sized(DWORD offset, BYTE size, DWORD value) {
    if (size == 1u) {
        DWORD a = offset & ~3u;
        DWORD s = (offset & 3u) * 8u;
        DWORD cur = hpet_read32(a);
        hpet_write32(a, (cur & ~(0xFFu << s)) | ((value & 0xFFu) << s));
        return;
    }
    if (size == 2u) {
        DWORD a = offset & ~3u;
        DWORD s = (offset & 2u) * 8u;
        DWORD cur = hpet_read32(a);
        hpet_write32(a, (cur & ~(0xFFFFu << s)) | ((value & 0xFFFFu) << s));
        return;
    }
    hpet_write32(offset, value);
}

/* ========================================================================= */
/*                       ACPI PM Timer Exported API                          */
/* ========================================================================= */

WASM_EXPORT void pmtimer_init(BYTE is_32bit) {
    pmtimer_reset_internal(is_32bit);
    if (!g_initialized) {
        hpet_reset_internal(HPET_PERIOD_14MHZ_FS);
        g_initialized = 1u;
    }
}

WASM_EXPORT void pmtimer_reset(void) {
    ensure_init();
    pmtimer_reset_internal(g_pmtimer.is_32bit);
}

WASM_EXPORT void pmtimer_set_32bit(BYTE is_32bit) {
    ensure_init();
    g_pmtimer.is_32bit = is_32bit ? 1u : 0u;
    if (!g_pmtimer.is_32bit) {
        g_pmtimer.last_raw &= PM_TMR_MASK24;
    }
}

WASM_EXPORT BYTE pmtimer_is_32bit(void) {
    ensure_init();
    return g_pmtimer.is_32bit;
}

WASM_EXPORT void pmtimer_set_freq_hz(QWORD freq_hz) {
    ensure_init();
    if (freq_hz != 0) {
        g_pmtimer.freq_hz = freq_hz;
    }
}

WASM_EXPORT QWORD pmtimer_get_freq_hz(void) {
    ensure_init();
    return g_pmtimer.freq_hz;
}

WASM_EXPORT void pmtimer_set_read_tick_ns(QWORD ns) {
    ensure_init();
    g_pmtimer.read_tick_ns = ns;
}

WASM_EXPORT QWORD pmtimer_ns_to_ticks(QWORD ns) {
    ensure_init();
    return mul_div_u64(ns, g_pmtimer.freq_hz, HPET_NS_PER_SEC, NULL);
}

WASM_EXPORT QWORD pmtimer_ticks_to_ns(QWORD ticks) {
    ensure_init();
    return mul_div_u64(ticks, HPET_NS_PER_SEC, g_pmtimer.freq_hz, NULL);
}

WASM_EXPORT DWORD pmtimer_mask_value(QWORD raw, BYTE is_32bit) {
    return (DWORD)(is_32bit ? (raw & PM_TMR_MASK32) : (raw & PM_TMR_MASK24));
}

WASM_EXPORT DWORD pmtimer_delta(DWORD prev, DWORD curr, BYTE is_32bit) {
    DWORD mask = is_32bit ? PM_TMR_MASK32 : PM_TMR_MASK24;
    return (curr - prev) & mask;
}

WASM_EXPORT QWORD pmtimer_delta_to_ns(DWORD delta) {
    ensure_init();
    return mul_div_u64((QWORD)delta, HPET_NS_PER_SEC, g_pmtimer.freq_hz, NULL);
}

INTERNAL DWORD pmtimer_advance_ns_internal(QWORD delta_ns) {
    if (delta_ns == 0) {
        return pmtimer_mask_value(g_pmtimer.ticks, g_pmtimer.is_32bit);
    }

    U128 prod = mul_u64_u64(delta_ns, g_pmtimer.freq_hz);
    QWORD lo = prod.lo + g_pmtimer.sub_ns_rem;
    if (lo < prod.lo) {
        prod.hi++;
    }
    prod.lo = lo;

    QWORD rem = 0;
    QWORD dticks = div_u128_u64(prod, HPET_NS_PER_SEC, &rem);
    g_pmtimer.sub_ns_rem = rem;

    QWORD mask = g_pmtimer.is_32bit ? (QWORD)PM_TMR_MASK32 : (QWORD)PM_TMR_MASK24;
    DWORD msb = g_pmtimer.is_32bit ? PM_TMR_MSB32 : PM_TMR_MSB24;
    DWORD prev_raw = g_pmtimer.last_raw & (DWORD)mask;

    g_pmtimer.ticks += dticks;
    DWORD curr_raw = (DWORD)(g_pmtimer.ticks & mask);

    /* Detect MSB falling edge (wraparound through 0) or full period skip */
    if (dticks >= (mask + 1ULL)) {
        g_pmtimer.tmr_sts = 1u;
        g_pmtimer.overflow_count++;
    } else if (((prev_raw ^ curr_raw) & msb) != 0 && (curr_raw & msb) == 0) {
        g_pmtimer.tmr_sts = 1u;
        g_pmtimer.overflow_count++;
    }

    g_pmtimer.last_raw = curr_raw;
    return curr_raw;
}

WASM_EXPORT DWORD pmtimer_advance_ns(QWORD delta_ns) {
    ensure_init();
    return pmtimer_advance_ns_internal(delta_ns);
}

WASM_EXPORT DWORD pmtimer_read(void) {
    ensure_init();
    if (g_pmtimer.read_tick_ns != 0) {
        return pmtimer_advance_ns_internal(g_pmtimer.read_tick_ns);
    }
    return pmtimer_mask_value(g_pmtimer.ticks, g_pmtimer.is_32bit);
}

WASM_EXPORT QWORD pmtimer_get_ticks(void) {
    ensure_init();
    return g_pmtimer.ticks;
}

WASM_EXPORT BYTE pmtimer_get_tmr_sts(void) {
    ensure_init();
    return g_pmtimer.tmr_sts;
}

WASM_EXPORT void pmtimer_clear_tmr_sts(void) {
    ensure_init();
    g_pmtimer.tmr_sts = 0u;
}

WASM_EXPORT DWORD pmtimer_get_overflow_count(void) {
    ensure_init();
    return g_pmtimer.overflow_count;
}
