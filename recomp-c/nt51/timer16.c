/*
 * NT 5.1 (Windows XP SP1) WOW16 TIMER.DRV (base/mvdm/wow16/timer)
 * 8254 PIT tick math, period/resolution clamping, 16-slot multimedia timer
 * event scheduler, and TDD message/error classifiers ported to freestanding
 * C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/:
 *   - timer/timer.inc:
 *       TDD_MINRESOLUTION (55 ms), TDD_MAX386RESOLUTION (1 ms),
 *       TDD_MAX286RESOLUTION (2 ms), TDD_MAXPERIOD (0xFFFF),
 *       TDD_MIN386PERIOD (1 ms), TDD_MIN286PERIOD (2 ms),
 *       MAXEVENTS (16), MASKINCREMENT (0x0010), MASKFILTER (0x000F),
 *       EVENT_CHECKING (1), EVENT_DESTROYING (2), EVENT_DESTROYED (4),
 *       TIME_BIOSEVENT (0x8000), EventStruct layout.
 *   - timer/timer.asm:
 *       tddIntPeriodTable[TDD_MINRESOLUTION], wMaxResolution, wMinPeriod,
 *       wNextID, tddBeginMinPeriod, tddEndMinPeriod, tddSetInterruptPeriod,
 *       tddSetTimerEvent, tddKillTimerEvent, tddGetDevCaps,
 *       tddTicksToMs (T * 0x10000 / ((1193 << 16) + 11796)),
 *       tddMsToTicks ((Ms * 38182) >> 5).
 *   - timer/local.asm:
 *       CurTime, wProgTime, wNextTime, dTickUpdate, tddISR, tddEvent
 *       (one-shot teardown + periodic catch-up loop).
 *   - timer/math.asm:
 *       qdiv (unsigned 64-by-32 bit divide returning quotient and remainder).
 *   - timer/api.asm:
 *       DriverProc message gate (msg >= DRV_RESERVED requires wEnabled != 0)
 *       and MsgTbl/tblCall286/tblCall386 dispatch table order.
 *   - inc/mmsystem.h, inc/mmddk.h, inc/windows.h:
 *       DRV_RESERVED (0x0800), TIMERR_NOERROR (0), TIMERR_BASE (96),
 *       TIMERR_NOCANDO (97), TIMERR_STRUCT (129),
 *       TIME_ONESHOT (0), TIME_PERIODIC (1),
 *       TDD_KILLTIMEREVENT (DRV_RESERVED + 0),
 *       TDD_SETTIMEREVENT (DRV_RESERVED + 4),
 *       TDD_GETSYSTEMTIME (DRV_RESERVED + 8),
 *       TDD_GETDEVCAPS (DRV_RESERVED + 12),
 *       TDD_BEGINMINPERIOD (DRV_RESERVED + 16),
 *       TDD_ENDMINPERIOD (DRV_RESERVED + 20).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- NT 5.1 TIMER.DRV constants (timer.inc, mmsystem.h, mmddk.h) --- */

#define PIT_CLOCK_HZ            1193182u
#define TDD_MINRESOLUTION       55u
#define TDD_MAX386RESOLUTION    1u
#define TDD_MAX286RESOLUTION    2u
#define TDD_MAXPERIOD           0xFFFFu
#define TDD_MIN386PERIOD        1u
#define TDD_MIN286PERIOD        2u

/* Fixed-point constants from timer.asm (tddTicksToMs / tddMsToTicks) */
#define TDD_TICKS_PER_MS_Q16    ((1193u << 16) + 11796u)  /* 78196212: 1193.18 * 65536 */
#define TDD_MS_TO_TICKS_Q5      38182u                    /* 1193.18 * 32 = 38181.76 */

#define MAXEVENTS               16u
#define MASKINCREMENT           0x0010u
#define MASKFILTER              0x000Fu

#define EVENT_CHECKING          1u
#define EVENT_DESTROYING        2u
#define EVENT_DESTROYED         4u

#define TIME_ONESHOT            0u
#define TIME_PERIODIC           1u
#define TIME_BIOSEVENT          0x8000u

#define DRV_RESERVED            0x0800u
#define TDD_KILLTIMEREVENT      (DRV_RESERVED + 0u)
#define TDD_SETTIMEREVENT       (DRV_RESERVED + 4u)
#define TDD_GETSYSTEMTIME       (DRV_RESERVED + 8u)
#define TDD_GETDEVCAPS          (DRV_RESERVED + 12u)
#define TDD_BEGINMINPERIOD      (DRV_RESERVED + 16u)
#define TDD_ENDMINPERIOD        (DRV_RESERVED + 20u)

#define TIMERR_NOERROR          0u
#define TIMERR_BASE             96u
#define TIMERR_NOCANDO          (TIMERR_BASE + 1u)
#define TIMERR_STRUCT           (TIMERR_BASE + 33u)

#define TIMECAPS_SIZE_16        4u  /* WORD wPeriodMin, WORD wPeriodMax (wow16) */
#define TIMECAPS_SIZE_32        8u  /* UINT wPeriodMin, UINT wPeriodMax (win32) */

/* --- EventStruct state matching timer.inc --- */

typedef struct {
    int32_t  evTime;        /* ticks remaining until next fire (signed, matches tddISR) */
    uint32_t evDelay;       /* event delay in ticks */
    uint32_t evCallback;    /* callback token / pointer */
    uint32_t evUser;        /* dwUser parameter */
    uint16_t evResolution;  /* event resolution in ms */
    uint16_t evID;          /* 0 = free, else (mask | slot) */
    uint16_t evFlags;       /* TIME_ONESHOT / TIME_PERIODIC / TIME_BIOSEVENT */
    uint8_t  evCreate;      /* creation flag */
    uint8_t  evDestroy;     /* EVENT_CHECKING / EVENT_DESTROYING / EVENT_DESTROYED */
} TimerEventSlot;

/* --- Static driver state (no heap, minimal stack usage) --- */

static TimerEventSlot g_events[MAXEVENTS];
static uint8_t        g_period_table[TDD_MINRESOLUTION];
static uint32_t       g_cur_ticks_lo;
static uint32_t       g_cur_ticks_hi;
static uint16_t       g_next_id;
static uint16_t       g_max_resolution = TDD_MAX386RESOLUTION;
static uint16_t       g_min_period     = TDD_MIN386PERIOD;
static uint16_t       g_next_time;     /* 0 means 65536 ticks in 8254 PIT */
static uint16_t       g_prog_time;
static uint8_t        g_enabled        = 1u;

/* --- Freestanding helpers (no libc memcpy/memset/__multi3 imports) --- */

static void t16_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

/*
 * Overflow-safe unsigned 64-by-32 bit division matching math.asm qdiv.
 * Uses restoring shift-subtract to avoid compiler libcall imports.
 */
static void t16_qdiv(uint32_t n_hi, uint32_t n_lo, uint32_t denom,
                     uint32_t *out_q_lo, uint32_t *out_r) {
    uint32_t rem = 0u;
    uint32_t quo_lo = 0u;
    uint32_t i;

    if (denom == 0u) {
        *out_q_lo = 0xFFFFFFFFu;
        *out_r = 0u;
        return;
    }

    /* Fast path when numerator fits in 32 bits. */
    if (n_hi == 0u) {
        *out_q_lo = n_lo / denom;
        *out_r = n_lo % denom;
        return;
    }

    /* Process 64 bits from MSB to LSB. */
    for (i = 0u; i < 64u; i++) {
        uint32_t carry = rem >> 31;
        uint32_t bit = (i < 32u) ? ((n_hi >> (31u - i)) & 1u)
                                 : ((n_lo >> (63u - i)) & 1u);
        rem = (rem << 1) | bit;
        if (i >= 32u) {
            quo_lo <<= 1;
        }
        if (carry != 0u || rem >= denom) {
            rem -= denom;
            if (i >= 32u) {
                quo_lo |= 1u;
            }
        }
    }

    *out_q_lo = quo_lo;
    *out_r = rem;
}

/*
 * Multiply two 32-bit unsigned integers into a 64-bit result (hi, lo)
 * using 16-bit limbs so clang emits no __multi3 helper import.
 */
static void t16_mul32_to_64(uint32_t a, uint32_t b,
                            uint32_t *out_hi, uint32_t *out_lo) {
    uint32_t a0 = a & 0xFFFFu;
    uint32_t a1 = a >> 16;
    uint32_t b0 = b & 0xFFFFu;
    uint32_t b1 = b >> 16;

    uint32_t p0 = a0 * b0;
    uint32_t p1 = a0 * b1;
    uint32_t p2 = a1 * b0;
    uint32_t p3 = a1 * b1;

    uint32_t mid = (p0 >> 16) + (p1 & 0xFFFFu) + (p2 & 0xFFFFu);
    uint32_t lo = (p0 & 0xFFFFu) | (mid << 16);
    uint32_t hi = p3 + (p1 >> 16) + (p2 >> 16) + (mid >> 16);

    *out_hi = hi;
    *out_lo = lo;
}

/*
 * Exact port of tddMsToTicks (timer.asm):
 *   T = (Ms * (WORD)(1193.18 * 20h)) / 20h = (Ms * 38182) >> 5
 */
static uint32_t t16_ms_to_ticks_internal(uint32_t ms) {
    uint32_t hi = 0u;
    uint32_t lo = 0u;
    t16_mul32_to_64(ms, TDD_MS_TO_TICKS_Q5, &hi, &lo);
    /* Shift (hi:lo) right by 5; saturate to UINT32_MAX on overflow. */
    if ((hi >> 5) != 0u) {
        return 0xFFFFFFFFu;
    }
    return (hi << 27) | (lo >> 5);
}

/*
 * Exact port of tddTicksToMs (timer.asm):
 *   Ms = (T * 10000h) / (DWORD)(1193.18 * 10000h)
 */
static uint32_t t16_ticks_to_ms_internal(uint32_t ticks_hi, uint32_t ticks_lo) {
    uint32_t n_hi = (ticks_hi << 16) | (ticks_lo >> 16);
    uint32_t n_lo = ticks_lo << 16;
    uint32_t q_lo = 0u;
    uint32_t rem = 0u;
    t16_qdiv(n_hi, n_lo, TDD_TICKS_PER_MS_Q16, &q_lo, &rem);
    return q_lo;
}

/*
 * Recompute programmed 8254 PIT reload value from g_period_table.
 * Matches tddSetInterruptPeriod in timer.asm.
 */
static void t16_set_interrupt_period(void) {
    uint32_t i;
    uint32_t period_ms = TDD_MINRESOLUTION;
    uint32_t ticks;

    for (i = 0u; i < TDD_MINRESOLUTION; i++) {
        if (g_period_table[i] != 0u) {
            period_ms = i + 1u;
            break;
        }
    }

    ticks = t16_ms_to_ticks_internal(period_ms);
    if (ticks > TDD_MAXPERIOD) {
        /* timer.asm: overflow of WORD programs 0 (meaning 65536 ticks). */
        ticks = 0u;
    }

    if ((uint16_t)ticks != g_next_time) {
        g_prog_time = g_next_time;
        g_next_time = (uint16_t)ticks;
    }
}

static uint32_t t16_begin_min_period_internal(uint32_t period_ms) {
    uint32_t idx;
    if (period_ms < (uint32_t)g_max_resolution || period_ms > TDD_MINRESOLUTION) {
        return TIMERR_NOCANDO;
    }
    idx = period_ms - 1u;
    if (g_period_table[idx] == 0xFFu) {
        return TIMERR_NOCANDO;
    }
    g_period_table[idx]++;
    if (g_period_table[idx] == 1u) {
        t16_set_interrupt_period();
    }
    return TIMERR_NOERROR;
}

static uint32_t t16_end_min_period_internal(uint32_t period_ms) {
    uint32_t idx;
    if (period_ms < (uint32_t)g_max_resolution || period_ms > TDD_MINRESOLUTION) {
        return TIMERR_NOCANDO;
    }
    idx = period_ms - 1u;
    if (g_period_table[idx] == 0u) {
        return TIMERR_NOCANDO;
    }
    g_period_table[idx]--;
    if (g_period_table[idx] == 0u) {
        t16_set_interrupt_period();
    }
    return TIMERR_NOERROR;
}

static uint32_t t16_resolve_event_resolution(uint32_t delay_ms, uint32_t res_ms) {
    uint32_t r = res_ms;
    if (r == 0u) {
        return (delay_ms < TDD_MINRESOLUTION) ? delay_ms : TDD_MINRESOLUTION;
    }
    if (r > TDD_MINRESOLUTION) {
        r = TDD_MINRESOLUTION;
    }
    if (r < (uint32_t)g_max_resolution) {
        r = (uint32_t)g_max_resolution;
    }
    if (delay_ms < r) {
        return (delay_ms < TDD_MINRESOLUTION) ? delay_ms : TDD_MINRESOLUTION;
    }
    return r;
}

/* =========================================================================
 * 1. 8254 PIT clock (1,193,182 Hz) <-> ms <-> ticks math exports
 * ========================================================================= */

WASM_EXPORT uint32_t timer16_pit_freq_hz(void) {
    return PIT_CLOCK_HZ;
}

WASM_EXPORT uint32_t timer16_qdiv_u64_u32_q(uint32_t n_hi, uint32_t n_lo, uint32_t denom) {
    uint32_t q = 0u;
    uint32_t r = 0u;
    t16_qdiv(n_hi, n_lo, denom, &q, &r);
    return q;
}

WASM_EXPORT uint32_t timer16_qdiv_u64_u32_r(uint32_t n_hi, uint32_t n_lo, uint32_t denom) {
    uint32_t q = 0u;
    uint32_t r = 0u;
    t16_qdiv(n_hi, n_lo, denom, &q, &r);
    return r;
}

/* Exact tddMsToTicks formula from timer.asm: (ms * 38182) >> 5, overflow-safe. */
WASM_EXPORT uint32_t timer16_ms_to_ticks(uint32_t ms) {
    return t16_ms_to_ticks_internal(ms);
}

/* Exact tddTicksToMs formula from timer.asm: (ticks * 0x10000) / 78196212. */
WASM_EXPORT uint32_t timer16_ticks_to_ms(uint32_t ticks) {
    return t16_ticks_to_ms_internal(0u, ticks);
}

WASM_EXPORT uint32_t timer16_ticks64_to_ms(uint32_t ticks_hi, uint32_t ticks_lo) {
    return t16_ticks_to_ms_internal(ticks_hi, ticks_lo);
}

/* Exact 1,193,182 Hz conversion: round((ms * 1193182) / 1000). */
WASM_EXPORT uint32_t timer16_ms_to_pit_ticks(uint32_t ms) {
    uint32_t hi = 0u;
    uint32_t lo = 0u;
    uint32_t q = 0u;
    uint32_t r = 0u;
    uint32_t new_lo;
    t16_mul32_to_64(ms, PIT_CLOCK_HZ, &hi, &lo);
    new_lo = lo + 500u;
    if (new_lo < lo) {
        hi++;
    }
    lo = new_lo;
    t16_qdiv(hi, lo, 1000u, &q, &r);
    return q;
}

/* Exact 1,193,182 Hz conversion: (ticks * 1000) / 1193182. */
WASM_EXPORT uint32_t timer16_pit_ticks_to_ms(uint32_t ticks) {
    uint32_t hi = 0u;
    uint32_t lo = 0u;
    uint32_t q = 0u;
    uint32_t r = 0u;
    t16_mul32_to_64(ticks, 1000u, &hi, &lo);
    t16_qdiv(hi, lo, PIT_CLOCK_HZ, &q, &r);
    return q;
}

/* 8254 PIT reload value for period in ms (0 represents 65536 ticks). */
WASM_EXPORT uint32_t timer16_pit_reload_for_ms(uint32_t ms) {
    uint32_t ticks = t16_ms_to_ticks_internal(ms);
    if (ticks > TDD_MAXPERIOD) {
        return 0u;
    }
    return ticks;
}

/* =========================================================================
 * 2. Resolution, TIMECAPS, period clamping & refcount tracker exports
 * ========================================================================= */

WASM_EXPORT void timer16_reset(void) {
    t16_zero_bytes((uint8_t *)g_events, (uint32_t)sizeof(g_events));
    t16_zero_bytes(g_period_table, (uint32_t)sizeof(g_period_table));
    g_cur_ticks_lo = 0u;
    g_cur_ticks_hi = 0u;
    g_next_id = 0u;
    g_max_resolution = TDD_MAX386RESOLUTION;
    g_min_period = TDD_MIN386PERIOD;
    g_next_time = 0u;
    g_prog_time = 0u;
    g_enabled = 1u;
}

WASM_EXPORT void timer16_set_cpu_mode(uint32_t is_286) {
    if (is_286 != 0u) {
        g_max_resolution = TDD_MAX286RESOLUTION;
        g_min_period = TDD_MIN286PERIOD;
    } else {
        g_max_resolution = TDD_MAX386RESOLUTION;
        g_min_period = TDD_MIN386PERIOD;
    }
}

WASM_EXPORT uint32_t timer16_get_period_min(void) {
    return (uint32_t)g_min_period;
}

WASM_EXPORT uint32_t timer16_get_period_max(void) {
    return TDD_MAXPERIOD;
}

WASM_EXPORT uint32_t timer16_get_min_resolution_default(void) {
    return TDD_MINRESOLUTION;
}

WASM_EXPORT uint32_t timer16_check_dev_caps_size(uint32_t cb) {
    if (cb == TIMECAPS_SIZE_16 || cb == TIMECAPS_SIZE_32) {
        return TIMERR_NOERROR;
    }
    return TIMERR_NOCANDO;
}

WASM_EXPORT uint32_t timer16_clamp_period(uint32_t ms) {
    if (ms < (uint32_t)g_min_period) {
        return (uint32_t)g_min_period;
    }
    if (ms > TDD_MAXPERIOD) {
        return TDD_MAXPERIOD;
    }
    return ms;
}

WASM_EXPORT uint32_t timer16_clamp_resolution(uint32_t delay_ms, uint32_t res_ms) {
    return t16_resolve_event_resolution(delay_ms, res_ms);
}

WASM_EXPORT uint32_t timer16_begin_min_period(uint32_t period_ms) {
    return t16_begin_min_period_internal(period_ms);
}

WASM_EXPORT uint32_t timer16_end_min_period(uint32_t period_ms) {
    return t16_end_min_period_internal(period_ms);
}

WASM_EXPORT uint32_t timer16_get_active_min_period(void) {
    uint32_t i;
    for (i = 0u; i < TDD_MINRESOLUTION; i++) {
        if (g_period_table[i] != 0u) {
            return i + 1u;
        }
    }
    return TDD_MINRESOLUTION;
}

WASM_EXPORT uint32_t timer16_get_period_refcount(uint32_t period_ms) {
    if (period_ms < 1u || period_ms > TDD_MINRESOLUTION) {
        return 0u;
    }
    return (uint32_t)g_period_table[period_ms - 1u];
}

WASM_EXPORT uint32_t timer16_get_next_reload(void) {
    return (uint32_t)g_next_time;
}

WASM_EXPORT uint32_t timer16_get_prev_reload(void) {
    return (uint32_t)g_prog_time;
}

/* =========================================================================
 * 3. 16-slot multimedia timer event scheduler exports
 * ========================================================================= */

WASM_EXPORT uint32_t timer16_max_events(void) {
    return MAXEVENTS;
}

WASM_EXPORT uint32_t timer16_set_event(uint32_t delay_ms, uint32_t res_ms,
                                       uint32_t flags, uint32_t callback,
                                       uint32_t user) {
    uint32_t resolution;
    uint32_t slot;
    uint16_t event_id;
    uint32_t delay_ticks;

    if (delay_ms < (uint32_t)g_min_period || delay_ms > TDD_MAXPERIOD) {
        return 0u;
    }

    resolution = t16_resolve_event_resolution(delay_ms, res_ms);

    for (slot = 0u; slot < MAXEVENTS; slot++) {
        if (g_events[slot].evID == 0u &&
            g_events[slot].evDestroy == 0u &&
            g_events[slot].evCreate == 0u) {
            g_events[slot].evCreate = 1u;
            break;
        }
    }
    if (slot == MAXEVENTS) {
        return 0u;
    }

    do {
        g_next_id = (uint16_t)(g_next_id + MASKINCREMENT);
    } while (g_next_id == 0u);
    event_id = (uint16_t)(g_next_id | (uint16_t)slot);

    g_events[slot].evResolution = (uint16_t)resolution;
    (void)t16_begin_min_period_internal(resolution);

    delay_ticks = t16_ms_to_ticks_internal(delay_ms);
    g_events[slot].evDelay = delay_ticks;
    g_events[slot].evTime = (int32_t)delay_ticks;
    g_events[slot].evCallback = callback;
    g_events[slot].evUser = user;
    g_events[slot].evFlags = (uint16_t)flags;
    g_events[slot].evID = event_id;

    return (uint32_t)event_id;
}

WASM_EXPORT uint32_t timer16_kill_event(uint32_t event_id) {
    uint32_t slot = event_id & MASKFILTER;
    TimerEventSlot *ev = &g_events[slot];

    if (event_id == 0u) {
        return TIMERR_NOCANDO;
    }
    if (ev->evDestroy == EVENT_DESTROYING) {
        return TIMERR_NOCANDO;
    }

    ev->evDestroy = EVENT_CHECKING;
    if ((uint32_t)ev->evID != event_id) {
        ev->evDestroy = 0u;
        return TIMERR_NOCANDO;
    }

    ev->evDestroy = EVENT_DESTROYING;
    ev->evID = 0u;
    (void)t16_end_min_period_internal((uint32_t)ev->evResolution);
    ev->evDestroy = 0u;
    ev->evCreate = 0u;
    return TIMERR_NOERROR;
}

/*
 * Advance virtual clock by delta_ms and return a 16-bit bitmask of event
 * slots that fired during this interval (bit s = slot s).
 */
WASM_EXPORT uint32_t timer16_advance_ms(uint32_t delta_ms) {
    uint32_t delta_ticks = t16_ms_to_ticks_internal(delta_ms);
    uint32_t fired_mask = 0u;
    uint32_t new_lo;
    uint32_t slot;

    new_lo = g_cur_ticks_lo + delta_ticks;
    if (new_lo < g_cur_ticks_lo) {
        g_cur_ticks_hi++;
    }
    g_cur_ticks_lo = new_lo;

    for (slot = 0u; slot < MAXEVENTS; slot++) {
        TimerEventSlot *ev = &g_events[slot];
        if (ev->evID == 0u || ev->evDestroy == EVENT_DESTROYING) {
            continue;
        }
        ev->evTime -= (int32_t)delta_ticks;
        if (ev->evTime <= 0) {
            fired_mask |= (1u << slot);
            if ((ev->evFlags & TIME_PERIODIC) != 0u) {
                if (ev->evDelay == 0u) {
                    ev->evTime = 0;
                } else {
                    while (ev->evTime <= 0) {
                        ev->evTime += (int32_t)ev->evDelay;
                    }
                }
            } else {
                ev->evID = 0u;
                ev->evCreate = 0u;
                ev->evDestroy = 0u;
                (void)t16_end_min_period_internal((uint32_t)ev->evResolution);
            }
        }
    }

    return fired_mask;
}

/* Return ms until earliest active event fires, or 0xFFFFFFFFu if none. */
WASM_EXPORT uint32_t timer16_next_fire_ms(void) {
    uint32_t found = 0u;
    uint32_t best_ticks = 0xFFFFFFFFu;
    uint32_t slot;

    for (slot = 0u; slot < MAXEVENTS; slot++) {
        TimerEventSlot *ev = &g_events[slot];
        uint32_t rem;
        if (ev->evID == 0u || ev->evDestroy == EVENT_DESTROYING) {
            continue;
        }
        rem = (ev->evTime <= 0) ? 0u : (uint32_t)ev->evTime;
        if (found == 0u || rem < best_ticks) {
            best_ticks = rem;
            found = 1u;
        }
    }

    if (found == 0u) {
        return 0xFFFFFFFFu;
    }
    return t16_ticks_to_ms_internal(0u, best_ticks);
}

WASM_EXPORT uint32_t timer16_get_active_count(void) {
    uint32_t count = 0u;
    uint32_t slot;
    for (slot = 0u; slot < MAXEVENTS; slot++) {
        if (g_events[slot].evID != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t timer16_get_system_time_ms(void) {
    return t16_ticks_to_ms_internal(g_cur_ticks_hi, g_cur_ticks_lo);
}

WASM_EXPORT uint32_t timer16_get_slot_id(uint32_t slot) {
    if (slot >= MAXEVENTS) {
        return 0u;
    }
    return (uint32_t)g_events[slot].evID;
}

WASM_EXPORT uint32_t timer16_get_slot_remaining_ms(uint32_t slot) {
    if (slot >= MAXEVENTS || g_events[slot].evID == 0u) {
        return 0xFFFFFFFFu;
    }
    if (g_events[slot].evTime <= 0) {
        return 0u;
    }
    return t16_ticks_to_ms_internal(0u, (uint32_t)g_events[slot].evTime);
}

WASM_EXPORT uint32_t timer16_get_slot_resolution(uint32_t slot) {
    if (slot >= MAXEVENTS || g_events[slot].evID == 0u) {
        return 0u;
    }
    return (uint32_t)g_events[slot].evResolution;
}

WASM_EXPORT uint32_t timer16_get_slot_flags(uint32_t slot) {
    if (slot >= MAXEVENTS || g_events[slot].evID == 0u) {
        return 0u;
    }
    return (uint32_t)g_events[slot].evFlags;
}

WASM_EXPORT uint32_t timer16_get_slot_callback(uint32_t slot) {
    if (slot >= MAXEVENTS || g_events[slot].evID == 0u) {
        return 0u;
    }
    return g_events[slot].evCallback;
}

WASM_EXPORT uint32_t timer16_get_slot_user(uint32_t slot) {
    if (slot >= MAXEVENTS || g_events[slot].evID == 0u) {
        return 0u;
    }
    return g_events[slot].evUser;
}

/* =========================================================================
 * 4. TDD message & TIMERR error code classifiers (api.asm, mmddk.h)
 * ========================================================================= */

WASM_EXPORT uint32_t timer16_is_tdd_msg(uint32_t msg) {
    switch (msg) {
        case TDD_KILLTIMEREVENT:
        case TDD_SETTIMEREVENT:
        case TDD_GETSYSTEMTIME:
        case TDD_GETDEVCAPS:
        case TDD_BEGINMINPERIOD:
        case TDD_ENDMINPERIOD:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t timer16_tdd_msg_index(uint32_t msg) {
    switch (msg) {
        case TDD_KILLTIMEREVENT: return 0u;
        case TDD_SETTIMEREVENT:  return 1u;
        case TDD_GETSYSTEMTIME:  return 2u;
        case TDD_GETDEVCAPS:     return 3u;
        case TDD_BEGINMINPERIOD: return 4u;
        case TDD_ENDMINPERIOD:   return 5u;
        default:                 return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t timer16_tdd_requires_enabled(uint32_t msg) {
    return (msg >= DRV_RESERVED) ? 1u : 0u;
}

WASM_EXPORT void timer16_set_enabled(uint32_t enabled) {
    g_enabled = (enabled != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t timer16_is_enabled(void) {
    return (uint32_t)g_enabled;
}

WASM_EXPORT uint32_t timer16_driver_proc_gate(uint32_t msg, uint32_t enabled) {
    if (msg >= DRV_RESERVED && enabled == 0u) {
        return TIMERR_NOCANDO;
    }
    return TIMERR_NOERROR;
}

WASM_EXPORT uint32_t timer16_is_timerr(uint32_t code) {
    return (code == TIMERR_NOERROR ||
            code == TIMERR_NOCANDO ||
            code == TIMERR_STRUCT) ? 1u : 0u;
}

WASM_EXPORT uint32_t timer16_classify_timerr(uint32_t code) {
    if (code == TIMERR_NOERROR) return 0u;
    if (code == TIMERR_NOCANDO) return 1u;
    if (code == TIMERR_STRUCT)  return 2u;
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t timer16_const_tdd_kill(void)          { return TDD_KILLTIMEREVENT; }
WASM_EXPORT uint32_t timer16_const_tdd_set(void)           { return TDD_SETTIMEREVENT; }
WASM_EXPORT uint32_t timer16_const_tdd_getsystime(void)    { return TDD_GETSYSTEMTIME; }
WASM_EXPORT uint32_t timer16_const_tdd_getdevcaps(void)    { return TDD_GETDEVCAPS; }
WASM_EXPORT uint32_t timer16_const_tdd_beginminperiod(void){ return TDD_BEGINMINPERIOD; }
WASM_EXPORT uint32_t timer16_const_tdd_endminperiod(void)  { return TDD_ENDMINPERIOD; }
WASM_EXPORT uint32_t timer16_const_timerr_noerror(void)    { return TIMERR_NOERROR; }
WASM_EXPORT uint32_t timer16_const_timerr_nocando(void)    { return TIMERR_NOCANDO; }
WASM_EXPORT uint32_t timer16_const_timerr_struct(void)     { return TIMERR_STRUCT; }
