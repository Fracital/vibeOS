/*
 * Windows XP SP1 WOW16 SYSTEM.DRV core port to freestanding C -> WASM.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/system/:
 *   - system.inc : res_low (54925 us), res_high (0), tiblock layout
 *   - timer.asm  : VECTOR (0x08), timerTable (8 slots + sentinel), cTimers,
 *                  enabled nesting flag, prevInt8Proc, cms, cmsRound,
 *                  timer_int, EnableSystemTimers, DisableSystemTimers,
 *                  CreateSystemTimer, KillSystemTimer
 *   - system.asm : InquireSystem (what=0 timer resolution), low_mem (20h*4)
 *   - envect.asm : HP Vectra vector save/restore (HPENTRY 0x6F)
 *   - system.def : exported ordinals (@1..@6)
 *
 * ABI notes:
 *   - Exported integer params use uint8_t/uint32_t (no signed char / signext i8).
 *   - Large state tables are static (64 KiB wasm32 stack limit).
 *   - No struct copies/zero-inits that lower to memcpy/memset imports.
 *   - No 64-bit multiplies that lower to __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* 8253/8254 PIT Timer 0 constants and NT 5.1 system.inc values */
#define SYSTEM16_PIT_BASE_HZ      1193182u
#define SYSTEM16_PIT_FULL_DIVISOR 65536u
#define SYSTEM16_RES_LOW_US       54925u /* system.inc: res_low EQU 54925 */
#define SYSTEM16_RES_HIGH         0u     /* system.inc: res_high EQU 0 */
#define SYSTEM16_INT_TIMER_VEC    0x08u  /* timer.asm: VECTOR equ 08h */
#define SYSTEM16_HP_ENTRY_VEC     0x6Fu  /* envect.asm: HPENTRY = 6Fh */

/* Reduced exact ratio: 1000 / 54925 == 40 / 2197 */
#define SYSTEM16_MS_TO_TICK_NUM   40u
#define SYSTEM16_MS_TO_TICK_DEN   2197u

/* timer.asm: timerTable holds 8 tiblock entries */
#define SYSTEM16_MAX_TIMERS       8u
#define SYSTEM16_UNUSED_RATE      0xFFFFu

/* IVT 0x00..0xFF real-mode interrupt vector table (4 bytes per entry) */
#define SYSTEM16_IVT_COUNT        256u
#define SYSTEM16_IVT_ENTRY_BYTES  4u

/* InquireSystem codes from system.asm */
#define SYSTEM16_INQ_TIMER_RES    0u
#define SYSTEM16_INQ_DRIVE_INFO   1u
#define SYSTEM16_INQ_ONE_DRIVE    2u

/* system.inc: tiblock { tirate, ticount, tiproc } */
typedef struct {
    uint16_t rate;     /* 0xFFFF = unused, 0 = every tick, >0 = tick reload */
    uint16_t count;    /* remaining ticks until fire */
    uint32_t proc;     /* opaque 16:16 far pointer or callback id */
} System16TimerSlot;

/* IVT saved handler entry for chain tracking */
typedef struct {
    uint32_t current;  /* active handler (seg:off or opaque id) */
    uint32_t saved;    /* previous handler saved at depth 0->1 */
    uint32_t nesting;  /* save nesting depth */
} System16IvtEntry;

/* Static driver state matching timer.asm DATA segment */
static System16TimerSlot g_timers[SYSTEM16_MAX_TIMERS];
static System16IvtEntry  g_ivt[SYSTEM16_IVT_COUNT];

static uint32_t g_c_timers = 0u;      /* timer.asm: cTimers */
static uint32_t g_enabled = 0u;       /* timer.asm: enabled (0=off, 1=on, >1=in ISR) */
static uint32_t g_prev_int8 = 0u;     /* timer.asm: prevInt8Proc */
static uint32_t g_cms = 0u;           /* timer.asm: cms (monotonic ms count) */
static uint32_t g_cms_round = 0u;     /* timer.asm: cmsRound (0..999 us remainder) */
static uint32_t g_tick_count = 0u;    /* total timer_int ticks processed */
static uint32_t g_pit_divisor = 0u;   /* hardware reload register (0 == 65536) */
static uint32_t g_initialized = 0u;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static void init_timers_unlocked(void) {
    uint32_t i;
    for (i = 0u; i < SYSTEM16_MAX_TIMERS; ++i) {
        g_timers[i].rate = (uint16_t)SYSTEM16_UNUSED_RATE;
        g_timers[i].count = 0u;
        g_timers[i].proc = 0u;
    }
}

WASM_EXPORT void system16_reset(void) {
    zero_bytes((uint8_t *)g_ivt, (uint32_t)sizeof(g_ivt));
    init_timers_unlocked();
    g_c_timers = 0u;
    g_enabled = 0u;
    g_prev_int8 = 0u;
    g_cms = 0u;
    g_cms_round = 0u;
    g_tick_count = 0u;
    g_pit_divisor = 0u;
    g_initialized = 1u;
}

static void ensure_init(void) {
    if (g_initialized == 0u) {
        system16_reset();
    }
}

/* --------------------------------------------------------------------------
 * 8253/8254 PIT Timer 0 rate math
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t system16_pit_base_hz(void) {
    return SYSTEM16_PIT_BASE_HZ;
}

WASM_EXPORT uint32_t system16_pit_res_us(void) {
    return SYSTEM16_RES_LOW_US;
}

WASM_EXPORT uint32_t system16_pit_effective_divisor(uint32_t reload) {
    uint32_t r = reload & 0xFFFFu;
    return (r == 0u) ? SYSTEM16_PIT_FULL_DIVISOR : r;
}

/* Return rounded integer Hz for a PIT Timer 0 reload value (0 => 65536 => 18 Hz). */
WASM_EXPORT uint32_t system16_pit_hz_from_divisor(uint32_t reload) {
    uint32_t div = system16_pit_effective_divisor(reload);
    return (SYSTEM16_PIT_BASE_HZ + (div >> 1)) / div;
}

/* Return frequency scaled by 1000 (milli-Hz): 0 => 18207 (18.2065 Hz). */
WASM_EXPORT uint32_t system16_pit_mhz_from_divisor(uint32_t reload) {
    uint32_t div = system16_pit_effective_divisor(reload);
    uint32_t q = (SYSTEM16_PIT_BASE_HZ / div) * 1000u;
    uint32_t r = SYSTEM16_PIT_BASE_HZ % div;
    /* Compute (r * 1000 + div/2) / div without 64-bit multiply */
    uint32_t acc = 0u;
    uint32_t i;
    for (i = 0u; i < 1000u; ++i) {
        acc += r;
        if (acc >= div) {
            acc -= div;
            q += 1u;
        }
    }
    if ((acc << 1) >= div) {
        q += 1u;
    }
    return q;
}

/* Return period in microseconds for a PIT Timer 0 reload value (0 => 54925 us). */
WASM_EXPORT uint32_t system16_pit_period_us_from_divisor(uint32_t reload) {
    uint32_t div = system16_pit_effective_divisor(reload);
    uint32_t q = 0u;
    uint32_t rem = 0u;
    uint32_t k;
    /* Compute floor(div * 1000000 / 1193182) without 64-bit multiply.
     * Note: 1000000 = 1000 * 1000, and 1000 * div fits in uint32_t (<= 65536000).
     */
    uint32_t num_step = div * 1000u;
    uint32_t q1 = num_step / SYSTEM16_PIT_BASE_HZ;
    uint32_t r1 = num_step % SYSTEM16_PIT_BASE_HZ;
    q = q1 * 1000u;
    for (k = 0u; k < 1000u; ++k) {
        rem += r1;
        if (rem >= SYSTEM16_PIT_BASE_HZ) {
            rem -= SYSTEM16_PIT_BASE_HZ;
            q += 1u;
        }
    }
    return q;
}

/* Convert target Hz into PIT reload word (0 represents 65536, min 18 Hz). */
WASM_EXPORT uint32_t system16_pit_divisor_from_hz(uint32_t hz) {
    uint32_t div;
    if (hz == 0u) {
        return 0u;
    }
    div = SYSTEM16_PIT_BASE_HZ / hz;
    if (div == 0u) {
        div = 1u;
    }
    if (div >= SYSTEM16_PIT_FULL_DIVISOR) {
        return 0u;
    }
    return div;
}

/* Convert target interval in ms into PIT reload word (0 => 65536 / ~54.925 ms). */
WASM_EXPORT uint32_t system16_pit_divisor_from_ms(uint32_t ms) {
    uint32_t div;
    if (ms == 0u) {
        return 1u;
    }
    if (ms >= 55u) {
        return 0u;
    }
    /* Max value: 54 * 1193182 + 500 = 64432328 (fits in uint32_t). */
    div = (ms * SYSTEM16_PIT_BASE_HZ + 500u) / 1000u;
    if (div == 0u) {
        div = 1u;
    }
    if (div >= SYSTEM16_PIT_FULL_DIVISOR) {
        return 0u;
    }
    return div;
}

WASM_EXPORT void system16_pit_set_divisor(uint32_t reload) {
    ensure_init();
    g_pit_divisor = reload & 0xFFFFu;
}

WASM_EXPORT uint32_t system16_pit_get_divisor(void) {
    ensure_init();
    return g_pit_divisor;
}

/* Exact ms -> SYSTEM.DRV ticks using 1000 / 54925 == 40 / 2197 (no __multi3). */
WASM_EXPORT uint32_t system16_ms_to_ticks(uint32_t ms) {
    uint32_t q = ms / SYSTEM16_MS_TO_TICK_DEN;
    uint32_t r = ms % SYSTEM16_MS_TO_TICK_DEN;
    return q * SYSTEM16_MS_TO_TICK_NUM + (r * SYSTEM16_MS_TO_TICK_NUM) / SYSTEM16_MS_TO_TICK_DEN;
}

/* Exact SYSTEM.DRV ticks -> floor(ms) using 54925 / 1000 == 2197 / 40 (no __multi3). */
WASM_EXPORT uint32_t system16_ticks_to_ms(uint32_t ticks) {
    uint32_t q = ticks / SYSTEM16_MS_TO_TICK_NUM;
    uint32_t r = ticks % SYSTEM16_MS_TO_TICK_NUM;
    return q * SYSTEM16_MS_TO_TICK_DEN + (r * SYSTEM16_MS_TO_TICK_DEN) / SYSTEM16_MS_TO_TICK_NUM;
}

/* CreateSystemTimer divisor calculation from timer.asm (rate_ms -> uint16 tick count). */
WASM_EXPORT uint32_t system16_rate_ms_to_tick_divisor(uint32_t rate_ms) {
    uint32_t ticks;
    if (rate_ms == 0u) {
        return 0u;
    }
    ticks = system16_ms_to_ticks(rate_ms);
    if (ticks > 0xFFFEu) {
        ticks = 0xFFFEu; /* 0xFFFF is reserved for unused tiblock */
    }
    return ticks;
}

/* --------------------------------------------------------------------------
 * System timer slot table (up to 8 CreateSystemTimer callbacks)
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t system16_max_timers(void) {
    return SYSTEM16_MAX_TIMERS;
}

WASM_EXPORT uint32_t system16_get_timer_count(void) {
    ensure_init();
    return g_c_timers;
}

WASM_EXPORT uint32_t system16_get_enabled(void) {
    ensure_init();
    return g_enabled;
}

/* timer.asm: EnableSystemTimers() */
WASM_EXPORT void system16_enable_system_timers(void) {
    ensure_init();
    if (g_enabled == 0u) {
        g_enabled = 1u;
    }
}

/* timer.asm: DisableSystemTimers() */
WASM_EXPORT void system16_disable_system_timers(void) {
    ensure_init();
    if (g_enabled != 0u) {
        g_enabled = 0u;
        /* Restore saved INT 8 vector when disabling. */
        g_ivt[SYSTEM16_INT_TIMER_VEC].current = g_prev_int8;
        if (g_ivt[SYSTEM16_INT_TIMER_VEC].nesting > 0u) {
            g_ivt[SYSTEM16_INT_TIMER_VEC].nesting -= 1u;
        }
    }
}

/* timer.asm: CreateSystemTimer(rate_ms, lpproc). Returns handle 1..8 or 0 on full table. */
WASM_EXPORT uint32_t system16_create_system_timer(uint32_t rate_ms, uint32_t lpproc) {
    uint32_t i;
    uint16_t ticks;
    ensure_init();

    ticks = (uint16_t)system16_rate_ms_to_tick_divisor(rate_ms);
    for (i = 0u; i < SYSTEM16_MAX_TIMERS; ++i) {
        if (g_timers[i].rate == (uint16_t)SYSTEM16_UNUSED_RATE) {
            g_timers[i].proc = lpproc;
            g_timers[i].count = ticks;
            g_timers[i].rate = ticks;
            g_c_timers += 1u;
            if (g_c_timers == 1u && g_enabled != 0u) {
                g_prev_int8 = g_ivt[SYSTEM16_INT_TIMER_VEC].current;
            }
            return i + 1u;
        }
    }
    return 0u;
}

/* Update tick rate on an active handle (1..8). Returns 1 on success, 0 on invalid handle. */
WASM_EXPORT uint32_t system16_set_timer_rate(uint32_t handle, uint32_t rate_ms) {
    uint32_t idx;
    uint16_t ticks;
    ensure_init();

    if (handle == 0u || handle > SYSTEM16_MAX_TIMERS) {
        return 0u;
    }
    idx = handle - 1u;
    if (g_timers[idx].rate == (uint16_t)SYSTEM16_UNUSED_RATE) {
        return 0u;
    }
    ticks = (uint16_t)system16_rate_ms_to_tick_divisor(rate_ms);
    g_timers[idx].rate = ticks;
    g_timers[idx].count = ticks;
    return 1u;
}

/* timer.asm: KillSystemTimer(htimer). Returns 1 if killed, 0 otherwise. */
WASM_EXPORT uint32_t system16_kill_system_timer(uint32_t handle) {
    uint32_t idx;
    ensure_init();

    if (handle == 0u || handle > SYSTEM16_MAX_TIMERS) {
        return 0u;
    }
    idx = handle - 1u;
    if (g_timers[idx].rate == (uint16_t)SYSTEM16_UNUSED_RATE) {
        return 0u;
    }
    g_timers[idx].rate = (uint16_t)SYSTEM16_UNUSED_RATE;
    g_timers[idx].count = 0u;
    g_timers[idx].proc = 0u;
    if (g_c_timers > 0u) {
        g_c_timers -= 1u;
    }
    if (g_c_timers == 0u && g_enabled != 0u) {
        g_ivt[SYSTEM16_INT_TIMER_VEC].current = g_prev_int8;
    }
    return 1u;
}

WASM_EXPORT uint32_t system16_get_timer_rate(uint32_t handle) {
    uint32_t idx;
    ensure_init();
    if (handle == 0u || handle > SYSTEM16_MAX_TIMERS) {
        return SYSTEM16_UNUSED_RATE;
    }
    idx = handle - 1u;
    return (uint32_t)g_timers[idx].rate;
}

WASM_EXPORT uint32_t system16_get_timer_count_rem(uint32_t handle) {
    uint32_t idx;
    ensure_init();
    if (handle == 0u || handle > SYSTEM16_MAX_TIMERS) {
        return 0u;
    }
    idx = handle - 1u;
    return (uint32_t)g_timers[idx].count;
}

WASM_EXPORT uint32_t system16_get_timer_proc(uint32_t handle) {
    uint32_t idx;
    ensure_init();
    if (handle == 0u || handle > SYSTEM16_MAX_TIMERS) {
        return 0u;
    }
    idx = handle - 1u;
    return g_timers[idx].proc;
}

/* Advance one hardware timer tick (timer.asm: timer_int).
 * Updates cms/cmsRound unconditionally, then walks active timerTable entries
 * if enabled == 1 (nesting guard). Returns bitmask (bit i = slot i+1 fired).
 */
WASM_EXPORT uint32_t system16_tick_advance(void) {
    uint32_t i;
    uint32_t fired = 0u;
    ensure_init();

    g_tick_count += 1u;

    /* timer.asm: cms += res_low / 1000; cmsRound += res_low % 1000 */
    g_cms += (SYSTEM16_RES_LOW_US / 1000u);
    g_cms_round += (SYSTEM16_RES_LOW_US % 1000u);
    if (g_cms_round >= 1000u) {
        g_cms_round -= 1000u;
        g_cms += 1u;
    }

    if (g_enabled != 1u) {
        return 0u;
    }

    g_enabled += 1u; /* nesting guard (>1 means inside INT 8 hook) */
    for (i = 0u; i < SYSTEM16_MAX_TIMERS; ++i) {
        uint16_t rate = g_timers[i].rate;
        if (rate == (uint16_t)SYSTEM16_UNUSED_RATE) {
            continue;
        }
        if (rate == 0u) {
            fired |= (1u << i);
        } else {
            if (g_timers[i].count > 0u) {
                g_timers[i].count -= 1u;
            }
            if (g_timers[i].count == 0u) {
                g_timers[i].count = rate;
                fired |= (1u << i);
            }
        }
    }
    g_enabled -= 1u;
    return fired;
}

/* --------------------------------------------------------------------------
 * Interrupt vector table (IVT 0x00..0xFF) and handler chain tracker
 * -------------------------------------------------------------------------- */

/* Byte offset in real-mode IVT at 0000:0000 (system.asm: low_mem = 20h * 4). */
WASM_EXPORT uint32_t system16_ivt_offset(uint8_t vec) {
    return (uint32_t)vec * SYSTEM16_IVT_ENTRY_BYTES;
}

WASM_EXPORT uint32_t system16_ivt_save(uint8_t vec, uint32_t new_handler) {
    uint32_t idx = (uint32_t)vec;
    uint32_t prev;
    ensure_init();

    prev = g_ivt[idx].current;
    if (g_ivt[idx].nesting == 0u) {
        g_ivt[idx].saved = prev;
    }
    g_ivt[idx].current = new_handler;
    g_ivt[idx].nesting += 1u;
    if (idx == SYSTEM16_INT_TIMER_VEC && g_ivt[idx].nesting == 1u) {
        g_prev_int8 = prev;
    }
    return prev;
}

WASM_EXPORT uint32_t system16_ivt_restore(uint8_t vec) {
    uint32_t idx = (uint32_t)vec;
    ensure_init();

    if (g_ivt[idx].nesting == 0u) {
        return g_ivt[idx].current;
    }
    g_ivt[idx].nesting -= 1u;
    if (g_ivt[idx].nesting == 0u) {
        g_ivt[idx].current = g_ivt[idx].saved;
        g_ivt[idx].saved = 0u;
    }
    return g_ivt[idx].current;
}

WASM_EXPORT uint32_t system16_ivt_get_current(uint8_t vec) {
    ensure_init();
    return g_ivt[(uint32_t)vec].current;
}

WASM_EXPORT uint32_t system16_ivt_get_saved(uint8_t vec) {
    ensure_init();
    return g_ivt[(uint32_t)vec].saved;
}

WASM_EXPORT uint32_t system16_ivt_get_nesting(uint8_t vec) {
    ensure_init();
    return g_ivt[(uint32_t)vec].nesting;
}

/* system.asm: InquireSystem(what, which) */
WASM_EXPORT uint32_t system16_inquire_system(uint32_t what, uint32_t which) {
    ensure_init();
    if (what == SYSTEM16_INQ_TIMER_RES) {
        (void)which;
        return SYSTEM16_RES_LOW_US;
    }
    if (what == SYSTEM16_INQ_DRIVE_INFO) {
        /* Real drive probing requires DOS INT 21h; return 0 (no drive info). */
        return 0u;
    }
    if (what == SYSTEM16_INQ_ONE_DRIVE) {
        return (which != 0u) ? 1u : 0u;
    }
    return 0u;
}

/* --------------------------------------------------------------------------
 * System time accumulator (GetSystemMsecSinceStart + wrap-safe delta)
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t system16_get_system_msec_since_start(void) {
    ensure_init();
    return g_cms;
}

WASM_EXPORT uint32_t system16_get_cms_round_us(void) {
    ensure_init();
    return g_cms_round;
}

WASM_EXPORT uint32_t system16_get_tick_count(void) {
    ensure_init();
    return g_tick_count;
}

/* Allow test harnesses to seed cms for 32-bit wrap-around verification. */
WASM_EXPORT void system16_set_system_msec_for_test(uint32_t ms, uint32_t round_us) {
    ensure_init();
    g_cms = ms;
    g_cms_round = (round_us >= 1000u) ? (round_us % 1000u) : round_us;
}

/* Unsigned 32-bit wrap-safe elapsed delta (now_ms - start_ms). */
WASM_EXPORT uint32_t system16_elapsed_ms(uint32_t start_ms, uint32_t now_ms) {
    return now_ms - start_ms;
}
