/*
 * Standalone freestanding wasm32 IBM PC core timer, interrupt, and CMOS RTC
 * register state machines:
 *   - Intel i8254 Programmable Interval Timer (PIT), ports 0x40..0x43
 *   - Intel i8259A Dual Programmable Interrupt Controller (PIC),
 *     master ports 0x20/0x21, slave ports 0xA0/0xA1, ELCR ports 0x4D0/0x4D1
 *   - Motorola MC146818 CMOS Real-Time Clock (RTC), ports 0x70/0x71
 *
 * Specifications & origins:
 *   - Intel 8254 Programmable Interval Timer Datasheet (Order No. 231164):
 *       3 independent 16-bit down counters at 1193182 Hz (14.31818 MHz / 12)
 *       Control word (0x43), RW access modes (latch, lobyte, hibyte, both)
 *       Read-back command (SC=3) for count and status byte latching
 *       Modes 0..5 (modes 6 and 7 alias 2 and 3), binary and 4-digit BCD count
 *   - Intel 8259A Programmable Interrupt Controller Datasheet (Order No. 231468):
 *       Master/slave cascade on IRQ2, ICW1..ICW4 init state machine
 *       OCW1 (IMR), OCW2 (non-specific/specific EOI, priority rotation),
 *       OCW3 (read IRR/ISR, poll mode, special mask mode)
 *       Edge/level trigger support, spurious IRQ7/IRQ15 handling
 *   - Motorola MC146818 / IBM PC AT Technical Reference CMOS RTC:
 *       128-byte CMOS RAM, index port 0x70 (bit 7 NMI mask), data port 0x71
 *       Registers 0x00..0x09 datetime/alarm, 0x0A..0x0D Status A/B/C/D,
 *       0x32 century, 0x2E..0x2F AT CMOS checksum (sum of 0x10..0x2D)
 *       BCD and binary modes, 24-hour and 12-hour AM/PM modes, leap years
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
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
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & scratch buffer ---- */

#define PIT_RTC_PIC_VERSION             0x00010000u
#define SCRATCH_BUF_SIZE                256u

static BYTE g_scratch[SCRATCH_BUF_SIZE];

/* ---- Freestanding memory helpers (volatile to prevent builtin emission) ---- */

INTERNAL void hw_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void hw_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

/* ============================================================================
 * PART 1: Intel i8254 Programmable Interval Timer (PIT)
 * ============================================================================ */

#define PIT_CLOCK_HZ                    1193182u
#define PIT_NUM_CHANNELS                3u

#define PIT_PORT_CH0                    0x40u
#define PIT_PORT_CH1                    0x41u
#define PIT_PORT_CH2                    0x42u
#define PIT_PORT_CMD                    0x43u

typedef struct {
    WORD  counter;          /* Current counting element (0..65535 or BCD 0..9999) */
    WORD  reload;           /* Reload / initial count register */
    WORD  latch_count;      /* Latched counter snapshot */
    BYTE  control;          /* Last control word bits 5..0 */
    BYTE  rw_mode;          /* 1=lobyte, 2=hibyte, 3=lobyte/hibyte */
    BYTE  mode;             /* Operating mode 0..5 */
    BYTE  bcd;              /* 0=binary, 1=4-digit BCD */
    BYTE  out;              /* Output pin level (0 or 1) */
    BYTE  gate;             /* Gate input level (0 or 1) */
    BYTE  null_count;       /* 1 if reload not yet transferred to counter */
    BYTE  write_state;      /* 0=expect low, 1=expect high (for rw_mode==3) */
    BYTE  read_state;       /* 0=expect low, 1=expect high (for rw_mode==3) */
    BYTE  count_latched;    /* 1 if counter latch is active */
    BYTE  latch_state;      /* 0=low, 1=high for latched reads */
    BYTE  status_latched;   /* 1 if read-back status byte is pending */
    BYTE  status_byte;      /* Latched status byte */
    BYTE  armed;            /* 1 if counter has been loaded / started */
    BYTE  triggered;        /* 1 if mode 1/5 gate rising edge armed/active */
    BYTE  mode0_pending;    /* 1 if mode 0 waiting for high byte load */
    BYTE  odd_toggle;       /* Mode 3 odd count half-period phase */
    DWORD irq_edges;        /* Rising edges counted on OUT pin */
    QWORD ticks_total;      /* Total PIT ticks processed on this channel */
} PitChannel;

typedef struct {
    PitChannel ch[PIT_NUM_CHANNELS];
    QWORD      total_cycles;
    DWORD      irq0_pending;
} PitState;

static PitState g_pit;

INTERNAL BYTE pit_bcd_valid_digit(BYTE d) {
    return (BYTE)(d <= 9u ? d : 9u);
}

INTERNAL WORD pit_bcd_to_bin16(WORD v) {
    WORD d0 = (WORD)pit_bcd_valid_digit((BYTE)(v & 0x0Fu));
    WORD d1 = (WORD)pit_bcd_valid_digit((BYTE)((v >> 4) & 0x0Fu));
    WORD d2 = (WORD)pit_bcd_valid_digit((BYTE)((v >> 8) & 0x0Fu));
    WORD d3 = (WORD)pit_bcd_valid_digit((BYTE)((v >> 12) & 0x0Fu));
    return (WORD)(d0 + d1 * 10u + d2 * 100u + d3 * 1000u);
}

INTERNAL WORD pit_bin_to_bcd16(DWORD v) {
    DWORD c = v % 10000u;
    WORD d0 = (WORD)(c % 10u); c /= 10u;
    WORD d1 = (WORD)(c % 10u); c /= 10u;
    WORD d2 = (WORD)(c % 10u); c /= 10u;
    WORD d3 = (WORD)(c % 10u);
    return (WORD)(d0 | (d1 << 4) | (d2 << 8) | (d3 << 12));
}

INTERNAL WORD pit_dec_val(WORD val, BYTE bcd, WORD step) {
    if (!bcd) {
        return (WORD)(val - step);
    }
    DWORD b = (DWORD)pit_bcd_to_bin16(val);
    if (b >= step) {
        b -= step;
    } else {
        b = (b + 10000u) - step;
    }
    return pit_bin_to_bcd16(b);
}

INTERNAL DWORD pit_effective_divisor(const PitChannel *c) {
    if (c->bcd) {
        WORD b = pit_bcd_to_bin16(c->reload);
        return (b == 0u) ? 10000u : (DWORD)b;
    }
    return (c->reload == 0u) ? 65536u : (DWORD)c->reload;
}

INTERNAL void pit_set_out(PitChannel *c, BYTE ch_idx, BYTE new_out) {
    BYTE val = (BYTE)(new_out ? 1u : 0u);
    if (c->out == 0u && val == 1u) {
        c->irq_edges++;
        if (ch_idx == 0u) {
            g_pit.irq0_pending++;
        }
    }
    c->out = val;
}

INTERNAL BYTE pit_build_status(const PitChannel *c) {
    BYTE st = 0u;
    st |= (BYTE)((c->out ? 1u : 0u) << 7);
    st |= (BYTE)((c->null_count ? 1u : 0u) << 6);
    st |= (BYTE)((c->rw_mode & 0x03u) << 4);
    st |= (BYTE)((c->mode & 0x07u) << 1);
    st |= (BYTE)(c->bcd & 0x01u);
    return st;
}

INTERNAL void pit_load_counter(PitChannel *c) {
    c->counter = c->reload;
    c->null_count = 0u;
    c->armed = 1u;
    c->odd_toggle = 0u;
}

INTERNAL void pit_step_channel_one(BYTE ch_idx) {
    PitChannel *c = &g_pit.ch[ch_idx];
    c->ticks_total++;

    if (!c->armed) {
        return;
    }

    switch (c->mode) {
    case 0u: /* Interrupt on Terminal Count */
        if (!c->gate || c->mode0_pending) {
            return;
        }
        c->counter = pit_dec_val(c->counter, c->bcd, 1u);
        if (c->counter == 0u) {
            pit_set_out(c, ch_idx, 1u);
        }
        break;

    case 1u: /* Hardware Retriggerable One-Shot */
        if (!c->triggered) {
            return;
        }
        c->counter = pit_dec_val(c->counter, c->bcd, 1u);
        if (c->counter == 0u) {
            pit_set_out(c, ch_idx, 1u);
        }
        break;

    case 2u: /* Rate Generator */
        if (!c->gate) {
            return;
        }
        if (c->counter == 1u) {
            /* Reload and bring OUT high on the next clock after low pulse */
            pit_load_counter(c);
            pit_set_out(c, ch_idx, 1u);
        } else {
            c->counter = pit_dec_val(c->counter, c->bcd, 1u);
            if (c->counter == 1u) {
                pit_set_out(c, ch_idx, 0u);
            } else {
                pit_set_out(c, ch_idx, 1u);
            }
        }
        break;

    case 3u: /* Square Wave Generator */
        if (!c->gate) {
            return;
        }
        {
            DWORD eff = pit_effective_divisor(c);
            if (eff & 1u) {
                /* Odd reload: high phase decrements by 1 then 2, low by 3 then 2 */
                if (c->out) {
                    if (c->counter <= 1u || (c->counter == 2u && c->odd_toggle)) {
                        pit_load_counter(c);
                        c->odd_toggle = 1u;
                        pit_set_out(c, ch_idx, 0u);
                    } else {
                        WORD step = (WORD)(c->odd_toggle ? 2u : 1u);
                        c->odd_toggle = 1u;
                        c->counter = pit_dec_val(c->counter, c->bcd, step);
                    }
                } else {
                    if (c->counter <= 3u && c->odd_toggle) {
                        pit_load_counter(c);
                        c->odd_toggle = 0u;
                        pit_set_out(c, ch_idx, 1u);
                    } else if (c->counter <= 2u) {
                        pit_load_counter(c);
                        c->odd_toggle = 0u;
                        pit_set_out(c, ch_idx, 1u);
                    } else {
                        WORD step = (WORD)(c->odd_toggle ? 2u : 3u);
                        c->odd_toggle = 1u;
                        c->counter = pit_dec_val(c->counter, c->bcd, step);
                    }
                }
            } else {
                /* Even reload: decrement by 2 per clock; flip OUT on hitting 0/reload */
                if (c->counter <= 2u && c->counter != 0u) {
                    pit_load_counter(c);
                    pit_set_out(c, ch_idx, (BYTE)(c->out ? 0u : 1u));
                } else {
                    c->counter = pit_dec_val(c->counter, c->bcd, 2u);
                }
            }
        }
        break;

    case 4u: /* Software Triggered Strobe */
        if (!c->gate) {
            return;
        }
        if (c->counter == 0u) {
            pit_set_out(c, ch_idx, 1u);
            c->counter = pit_dec_val(c->counter, c->bcd, 1u);
        } else {
            c->counter = pit_dec_val(c->counter, c->bcd, 1u);
            if (c->counter == 0u) {
                pit_set_out(c, ch_idx, 0u);
            }
        }
        break;

    case 5u: /* Hardware Triggered Strobe */
        if (!c->triggered) {
            return;
        }
        if (c->counter == 0u) {
            pit_set_out(c, ch_idx, 1u);
            c->counter = pit_dec_val(c->counter, c->bcd, 1u);
        } else {
            c->counter = pit_dec_val(c->counter, c->bcd, 1u);
            if (c->counter == 0u) {
                pit_set_out(c, ch_idx, 0u);
            }
        }
        break;

    default:
        break;
    }
}

INTERNAL void pit_latch_channel(BYTE ch_idx) {
    PitChannel *c = &g_pit.ch[ch_idx];
    if (!c->count_latched) {
        c->latch_count = c->counter;
        c->count_latched = 1u;
        c->latch_state = (BYTE)((c->rw_mode == 2u) ? 1u : 0u);
    }
}

WASM_EXPORT DWORD pit_get_clock_hz(void) {
    return PIT_CLOCK_HZ;
}

WASM_EXPORT void pit_reset(void) {
    BYTE i;
    hw_memzero(&g_pit, sizeof(g_pit));
    for (i = 0u; i < PIT_NUM_CHANNELS; i++) {
        PitChannel *c = &g_pit.ch[i];
        c->rw_mode = 3u;
        c->mode = (BYTE)((i == 0u) ? 3u : 2u);
        c->control = (BYTE)((c->rw_mode << 4) | (c->mode << 1));
        c->reload = 0u;
        c->counter = 0u;
        c->out = 1u;
        /* Channel 0 and 1 gates are wired high on IBM PC; channel 2 uses port 0x61 bit 0 */
        c->gate = (BYTE)((i < 2u) ? 1u : 0u);
        c->null_count = 0u;
        c->armed = (BYTE)((i < 2u) ? 1u : 0u);
    }
}

WASM_EXPORT void pit_write_port(DWORD port, BYTE val) {
    if (port == PIT_PORT_CMD) {
        BYTE sc = (BYTE)((val >> 6) & 0x03u);
        if (sc == 3u) {
            /* Read-back command */
            BYTE latch_count  = (BYTE)(((val & 0x20u) == 0u) ? 1u : 0u);
            BYTE latch_status = (BYTE)(((val & 0x10u) == 0u) ? 1u : 0u);
            BYTE i;
            for (i = 0u; i < PIT_NUM_CHANNELS; i++) {
                if (val & (1u << (i + 1u))) {
                    PitChannel *c = &g_pit.ch[i];
                    if (latch_status && !c->status_latched) {
                        c->status_byte = pit_build_status(c);
                        c->status_latched = 1u;
                    }
                    if (latch_count) {
                        pit_latch_channel(i);
                    }
                }
            }
            return;
        }

        BYTE rw = (BYTE)((val >> 4) & 0x03u);
        PitChannel *c = &g_pit.ch[sc];
        if (rw == 0u) {
            /* Counter latch command */
            pit_latch_channel(sc);
            return;
        }

        BYTE mode = (BYTE)((val >> 1) & 0x07u);
        if (mode >= 6u) {
            /* Intel 8254: modes 6 and 7 are aliases for modes 2 and 3 */
            mode = (BYTE)(mode - 4u);
        }

        c->control = (BYTE)(val & 0x3Fu);
        c->rw_mode = rw;
        c->mode = mode;
        c->bcd = (BYTE)(val & 0x01u);
        c->write_state = 0u;
        c->read_state = 0u;
        c->count_latched = 0u;
        c->status_latched = 0u;
        c->null_count = 1u;
        c->armed = 0u;
        c->triggered = 0u;
        c->mode0_pending = 0u;
        c->odd_toggle = 0u;
        /* Initial OUT state: Mode 0 starts LOW; Modes 1..5 start HIGH */
        c->out = (BYTE)((mode == 0u) ? 0u : 1u);
        return;
    }

    if (port >= PIT_PORT_CH0 && port <= PIT_PORT_CH2) {
        BYTE ch_idx = (BYTE)(port - PIT_PORT_CH0);
        PitChannel *c = &g_pit.ch[ch_idx];
        BYTE load_now = 0u;

        switch (c->rw_mode) {
        case 1u: /* lobyte only */
            c->reload = (WORD)((c->reload & 0xFF00u) | (WORD)val);
            load_now = 1u;
            break;

        case 2u: /* hibyte only */
            c->reload = (WORD)((c->reload & 0x00FFu) | ((WORD)val << 8));
            load_now = 1u;
            break;

        case 3u: /* lobyte then hibyte */
            if (c->write_state == 0u) {
                c->reload = (WORD)((c->reload & 0xFF00u) | (WORD)val);
                c->write_state = 1u;
                c->null_count = 1u;
                if (c->mode == 0u) {
                    /* Mode 0 halts counting on writing lobyte until hibyte arrives */
                    c->mode0_pending = 1u;
                    c->out = 0u;
                }
            } else {
                c->reload = (WORD)((c->reload & 0x00FFu) | ((WORD)val << 8));
                c->write_state = 0u;
                c->mode0_pending = 0u;
                load_now = 1u;
            }
            break;

        default:
            break;
        }

        if (load_now) {
            if (c->mode == 0u) {
                c->out = 0u;
                pit_load_counter(c);
            } else if (c->mode == 4u) {
                c->out = 1u;
                pit_load_counter(c);
            } else if (c->mode == 1u || c->mode == 5u) {
                /* Wait for gate rising edge to load/start */
                c->null_count = 1u;
            } else {
                /* Modes 2 and 3: load immediately if not yet armed, else take effect on next cycle */
                if (!c->armed) {
                    pit_load_counter(c);
                } else {
                    c->null_count = 0u;
                }
            }
        }
    }
}

WASM_EXPORT BYTE pit_read_port(DWORD port) {
    if (port < PIT_PORT_CH0 || port > PIT_PORT_CH2) {
        return 0xFFu;
    }

    PitChannel *c = &g_pit.ch[port - PIT_PORT_CH0];

    /* Read-back status byte takes priority over latched/live count */
    if (c->status_latched) {
        c->status_latched = 0u;
        return c->status_byte;
    }

    if (c->count_latched) {
        BYTE ret;
        if (c->rw_mode == 1u) {
            ret = (BYTE)(c->latch_count & 0xFFu);
            c->count_latched = 0u;
        } else if (c->rw_mode == 2u) {
            ret = (BYTE)((c->latch_count >> 8) & 0xFFu);
            c->count_latched = 0u;
        } else {
            if (c->latch_state == 0u) {
                ret = (BYTE)(c->latch_count & 0xFFu);
                c->latch_state = 1u;
            } else {
                ret = (BYTE)((c->latch_count >> 8) & 0xFFu);
                c->latch_state = 0u;
                c->count_latched = 0u;
            }
        }
        return ret;
    }

    if (c->rw_mode == 1u) {
        return (BYTE)(c->counter & 0xFFu);
    }
    if (c->rw_mode == 2u) {
        return (BYTE)((c->counter >> 8) & 0xFFu);
    }
    if (c->read_state == 0u) {
        c->read_state = 1u;
        return (BYTE)(c->counter & 0xFFu);
    }
    c->read_state = 0u;
    return (BYTE)((c->counter >> 8) & 0xFFu);
}

WASM_EXPORT void pit_set_gate(BYTE ch_idx, BYTE level) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return;
    }
    PitChannel *c = &g_pit.ch[ch_idx];
    BYTE new_gate = (BYTE)(level ? 1u : 0u);
    BYTE rising = (BYTE)((c->gate == 0u && new_gate == 1u) ? 1u : 0u);
    c->gate = new_gate;

    switch (c->mode) {
    case 1u: /* One-shot triggers on rising edge */
        if (rising) {
            pit_load_counter(c);
            c->out = 0u;
            c->triggered = 1u;
        }
        break;
    case 2u:
    case 3u:
        if (!new_gate) {
            pit_set_out(c, ch_idx, 1u);
        } else if (rising) {
            pit_load_counter(c);
        }
        break;
    case 5u: /* Hardware triggered strobe */
        if (rising) {
            pit_load_counter(c);
            c->triggered = 1u;
        }
        break;
    default:
        break;
    }
}

WASM_EXPORT BYTE pit_get_gate(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return g_pit.ch[ch_idx].gate;
}

WASM_EXPORT BYTE pit_get_out(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return g_pit.ch[ch_idx].out;
}

WASM_EXPORT BYTE pit_get_mode(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return g_pit.ch[ch_idx].mode;
}

WASM_EXPORT WORD pit_get_reload(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return g_pit.ch[ch_idx].reload;
}

WASM_EXPORT WORD pit_get_counter(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return g_pit.ch[ch_idx].counter;
}

WASM_EXPORT DWORD pit_get_divisor(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return pit_effective_divisor(&g_pit.ch[ch_idx]);
}

WASM_EXPORT double pit_get_freq_hz(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0.0;
    }
    DWORD div = pit_effective_divisor(&g_pit.ch[ch_idx]);
    if (div == 0u) {
        return 0.0;
    }
    return (double)PIT_CLOCK_HZ / (double)div;
}

WASM_EXPORT DWORD pit_set_freq_hz(BYTE ch_idx, DWORD freq_hz) {
    if (ch_idx >= PIT_NUM_CHANNELS || freq_hz == 0u) {
        return 0u;
    }
    DWORD div = PIT_CLOCK_HZ / freq_hz;
    if (div < 1u) {
        div = 1u;
    }
    if (div > 65536u) {
        div = 65536u;
    }
    WORD reload = (WORD)((div == 65536u) ? 0u : div);
    /* Write control word: rw=lobyte/hibyte (3), mode=current, bcd=0 */
    BYTE mode = g_pit.ch[ch_idx].mode;
    pit_write_port(PIT_PORT_CMD, (BYTE)((ch_idx << 6) | 0x30u | (mode << 1)));
    pit_write_port(PIT_PORT_CH0 + ch_idx, (BYTE)(reload & 0xFFu));
    pit_write_port(PIT_PORT_CH0 + ch_idx, (BYTE)((reload >> 8) & 0xFFu));
    return PIT_CLOCK_HZ / div;
}

/* Advance all 3 PIT channels by `cycles` 1.193182 MHz ticks.
 * Returns number of IRQ0 rising edges generated during this call. */
WASM_EXPORT DWORD pit_tick(DWORD cycles) {
    DWORD before = g_pit.irq0_pending;
    DWORD i;
    for (i = 0u; i < cycles; i++) {
        pit_step_channel_one(0u);
        pit_step_channel_one(1u);
        pit_step_channel_one(2u);
    }
    g_pit.total_cycles += (QWORD)cycles;
    return g_pit.irq0_pending - before;
}

WASM_EXPORT DWORD pit_consume_irq0_edges(void) {
    DWORD n = g_pit.irq0_pending;
    g_pit.irq0_pending = 0u;
    return n;
}

WASM_EXPORT DWORD pit_get_irq_edges(BYTE ch_idx) {
    if (ch_idx >= PIT_NUM_CHANNELS) {
        return 0u;
    }
    return g_pit.ch[ch_idx].irq_edges;
}

WASM_EXPORT QWORD pit_get_total_cycles(void) {
    return g_pit.total_cycles;
}

/* ============================================================================
 * PART 2: Intel i8259A Dual Programmable Interrupt Controller (PIC)
 * ============================================================================ */

#define PIC1_CMD                        0x20u
#define PIC1_DATA                       0x21u
#define PIC2_CMD                        0xA0u
#define PIC2_DATA                       0xA1u
#define PIC1_ELCR                       0x4D0u
#define PIC2_ELCR                       0x4D1u

#define PIC_CASCADE_IRQ                 2u

typedef struct {
    BYTE irr;               /* Interrupt Request Register */
    BYTE isr;               /* In-Service Register */
    BYTE imr;               /* Interrupt Mask Register (1 = masked) */
    BYTE elcr;              /* 1 = level-triggered, 0 = edge-triggered */
    BYTE irq_lines;         /* Current physical input pin levels */
    BYTE vector_base;       /* ICW2 base vector (bits 7..3) */
    BYTE icw1;              /* ICW1 saved byte */
    BYTE icw3;              /* ICW3 cascade mask (master) or ID (slave) */
    BYTE icw4;              /* ICW4 mode register */
    BYTE init_state;        /* 0=ready, 1=expect ICW2, 2=expect ICW3, 3=expect ICW4 */
    BYTE single_mode;       /* ICW1 bit 1 */
    BYTE expect_icw4;       /* ICW1 bit 0 */
    BYTE level_triggered;   /* ICW1 bit 3 */
    BYTE aeoi;              /* ICW4 bit 1 (auto EOI) */
    BYTE mode_8086;         /* ICW4 bit 0 */
    BYTE sfnm;              /* ICW4 bit 4 (special fully nested mode) */
    BYTE read_isr;          /* OCW3: 0=read IRR, 1=read ISR */
    BYTE poll_mode;         /* OCW3 bit 2 */
    BYTE special_mask;      /* OCW3 special mask mode */
    BYTE priority_base;     /* Lowest priority IRQ (default 7 => IRQ0 highest) */
    BYTE auto_rotate;       /* Rotate in AEOI mode */
    BYTE last_irq;          /* Last acknowledged IRQ for spurious check */
} PicChip;

typedef struct {
    PicChip master;
    PicChip slave;
} DualPic;

static DualPic g_pic;

INTERNAL INT32 pic_highest_bit(const PicChip *p, BYTE mask) {
    if (mask == 0u) {
        return -1;
    }
    BYTE prio = (BYTE)((p->priority_base + 1u) & 7u);
    BYTE i;
    for (i = 0u; i < 8u; i++) {
        BYTE irq = (BYTE)((prio + i) & 7u);
        if (mask & (1u << irq)) {
            return (INT32)irq;
        }
    }
    return -1;
}

INTERNAL INT32 pic_chip_pending_irq(const PicChip *p) {
    BYTE unmasked = (BYTE)(p->irr & (BYTE)(~p->imr));
    if (unmasked == 0u) {
        return -1;
    }
    INT32 best_req = pic_highest_bit(p, unmasked);
    if (best_req < 0) {
        return -1;
    }
    if (p->special_mask) {
        /* Special mask mode ignores ISR bits that are masked in IMR */
        BYTE active_isr = (BYTE)(p->isr & (BYTE)(~p->imr));
        if (active_isr != 0u) {
            INT32 best_isr = pic_highest_bit(p, active_isr);
            BYTE req_dist = (BYTE)(((BYTE)best_req - (BYTE)(p->priority_base + 1u)) & 7u);
            BYTE isr_dist = (BYTE)(((BYTE)best_isr - (BYTE)(p->priority_base + 1u)) & 7u);
            if (isr_dist <= req_dist) {
                return -1;
            }
        }
        return best_req;
    }
    if (p->isr != 0u) {
        INT32 best_isr = pic_highest_bit(p, p->isr);
        BYTE req_dist = (BYTE)(((BYTE)best_req - (BYTE)(p->priority_base + 1u)) & 7u);
        BYTE isr_dist = (BYTE)(((BYTE)best_isr - (BYTE)(p->priority_base + 1u)) & 7u);
        if (p->sfnm) {
            if (isr_dist < req_dist) {
                return -1;
            }
        } else {
            if (isr_dist <= req_dist) {
                return -1;
            }
        }
    }
    return best_req;
}

INTERNAL void pic_update_cascade(void) {
    INT32 slave_irq = pic_chip_pending_irq(&g_pic.slave);
    BYTE bit = (BYTE)(1u << PIC_CASCADE_IRQ);
    if (slave_irq >= 0) {
        g_pic.master.irq_lines |= bit;
        g_pic.master.irr |= bit;
    } else {
        g_pic.master.irq_lines &= (BYTE)(~bit);
        g_pic.master.irr &= (BYTE)(~bit);
    }
}

INTERNAL void pic_chip_reset(PicChip *p, BYTE vector_base, BYTE icw3) {
    hw_memzero(p, sizeof(*p));
    p->vector_base = (BYTE)(vector_base & 0xF8u);
    p->icw3 = icw3;
    p->icw4 = 0x01u;
    p->mode_8086 = 1u;
    p->priority_base = 7u; /* IRQ0 has highest priority */
}

WASM_EXPORT void pic_reset(void) {
    pic_chip_reset(&g_pic.master, 0x08u, 0x04u); /* Master cascade mask: bit 2 */
    pic_chip_reset(&g_pic.slave,  0x70u, 0x02u); /* Slave cascade ID: 2 */
}

INTERNAL void pic_write_cmd(PicChip *p, BYTE val) {
    if (val & 0x10u) {
        /* ICW1 */
        p->icw1 = val;
        p->expect_icw4 = (BYTE)(val & 0x01u);
        p->single_mode = (BYTE)((val >> 1) & 0x01u);
        p->level_triggered = (BYTE)((val >> 3) & 0x01u);
        p->imr = 0u;
        p->isr = 0u;
        p->irr = 0u;
        p->read_isr = 0u;
        p->poll_mode = 0u;
        p->special_mask = 0u;
        p->priority_base = 7u;
        p->auto_rotate = 0u;
        p->init_state = 1u; /* Expect ICW2 */
        return;
    }

    if ((val & 0x18u) == 0x08u) {
        /* OCW3 */
        if (val & 0x02u) {
            p->read_isr = (BYTE)(val & 0x01u);
        }
        p->poll_mode = (BYTE)((val & 0x04u) ? 1u : 0u);
        if (val & 0x40u) {
            p->special_mask = (BYTE)((val & 0x20u) ? 1u : 0u);
        }
        return;
    }

    /* OCW2 */
    BYTE cmd = (BYTE)((val >> 5) & 0x07u);
    BYTE irq = (BYTE)(val & 0x07u);
    INT32 highest;

    switch (cmd) {
    case 0u: /* Rotate in AEOI mode (clear) */
        p->auto_rotate = 0u;
        break;
    case 1u: /* Non-specific EOI */
        highest = pic_highest_bit(p, p->isr);
        if (highest >= 0) {
            p->isr &= (BYTE)(~(1u << (BYTE)highest));
        }
        break;
    case 2u: /* No-op */
        break;
    case 3u: /* Specific EOI */
        p->isr &= (BYTE)(~(1u << irq));
        break;
    case 4u: /* Rotate in AEOI mode (set) */
        p->auto_rotate = 1u;
        break;
    case 5u: /* Rotate on non-specific EOI */
        highest = pic_highest_bit(p, p->isr);
        if (highest >= 0) {
            p->isr &= (BYTE)(~(1u << (BYTE)highest));
            p->priority_base = (BYTE)highest;
        }
        break;
    case 6u: /* Set priority command */
        p->priority_base = irq;
        break;
    case 7u: /* Rotate on specific EOI */
        p->isr &= (BYTE)(~(1u << irq));
        p->priority_base = irq;
        break;
    default:
        break;
    }
}

INTERNAL void pic_write_data(PicChip *p, BYTE val) {
    switch (p->init_state) {
    case 1u: /* ICW2: interrupt vector base */
        p->vector_base = (BYTE)(val & 0xF8u);
        if (p->single_mode) {
            p->init_state = (BYTE)(p->expect_icw4 ? 3u : 0u);
        } else {
            p->init_state = 2u;
        }
        break;
    case 2u: /* ICW3: cascade register */
        p->icw3 = val;
        p->init_state = (BYTE)(p->expect_icw4 ? 3u : 0u);
        break;
    case 3u: /* ICW4: mode flags */
        p->icw4 = val;
        p->mode_8086 = (BYTE)(val & 0x01u);
        p->aeoi = (BYTE)((val >> 1) & 0x01u);
        p->sfnm = (BYTE)((val >> 4) & 0x01u);
        p->init_state = 0u;
        break;
    default: /* OCW1: IMR */
        p->imr = val;
        break;
    }
}

INTERNAL BYTE pic_chip_ack(PicChip *p) {
    INT32 irq = pic_chip_pending_irq(p);
    if (irq < 0) {
        /* Spurious interrupt returns IRQ7 on this chip */
        p->last_irq = 7u;
        return 7u;
    }
    BYTE bit = (BYTE)(1u << (BYTE)irq);
    if (!(p->level_triggered || (p->elcr & bit))) {
        p->irr &= (BYTE)(~bit);
    }
    if (!p->aeoi) {
        p->isr |= bit;
    } else if (p->auto_rotate) {
        p->priority_base = (BYTE)irq;
    }
    p->last_irq = (BYTE)irq;
    return (BYTE)irq;
}

INTERNAL BYTE pic_read_cmd(PicChip *p) {
    if (p->poll_mode) {
        p->poll_mode = 0u;
        INT32 irq = pic_chip_pending_irq(p);
        if (irq >= 0) {
            pic_chip_ack(p);
            return (BYTE)(0x80u | (BYTE)irq);
        }
        return 0x00u;
    }
    return p->read_isr ? p->isr : p->irr;
}

WASM_EXPORT void pic_write_port(DWORD port, BYTE val) {
    switch (port) {
    case PIC1_CMD:
        pic_write_cmd(&g_pic.master, val);
        pic_update_cascade();
        break;
    case PIC1_DATA:
        pic_write_data(&g_pic.master, val);
        pic_update_cascade();
        break;
    case PIC2_CMD:
        pic_write_cmd(&g_pic.slave, val);
        pic_update_cascade();
        break;
    case PIC2_DATA:
        pic_write_data(&g_pic.slave, val);
        pic_update_cascade();
        break;
    case PIC1_ELCR:
        g_pic.master.elcr = (BYTE)(val & 0xF8u);
        break;
    case PIC2_ELCR:
        g_pic.slave.elcr = (BYTE)(val & 0xDEu);
        break;
    default:
        break;
    }
}

WASM_EXPORT BYTE pic_read_port(DWORD port) {
    switch (port) {
    case PIC1_CMD:
        {
            BYTE r = pic_read_cmd(&g_pic.master);
            pic_update_cascade();
            return r;
        }
    case PIC1_DATA:
        return g_pic.master.imr;
    case PIC2_CMD:
        {
            BYTE r = pic_read_cmd(&g_pic.slave);
            pic_update_cascade();
            return r;
        }
    case PIC2_DATA:
        return g_pic.slave.imr;
    case PIC1_ELCR:
        return g_pic.master.elcr;
    case PIC2_ELCR:
        return g_pic.slave.elcr;
    default:
        return 0xFFu;
    }
}

WASM_EXPORT void pic_raise_irq(BYTE irq) {
    if (irq >= 16u) {
        return;
    }
    PicChip *p = (irq < 8u) ? &g_pic.master : &g_pic.slave;
    BYTE line = (BYTE)(irq & 7u);
    BYTE bit = (BYTE)(1u << line);
    BYTE prev = (BYTE)(p->irq_lines & bit);
    p->irq_lines |= bit;
    if (p->level_triggered || (p->elcr & bit) || !prev) {
        p->irr |= bit;
    }
    if (irq >= 8u) {
        pic_update_cascade();
    }
}

WASM_EXPORT void pic_lower_irq(BYTE irq) {
    if (irq >= 16u) {
        return;
    }
    PicChip *p = (irq < 8u) ? &g_pic.master : &g_pic.slave;
    BYTE line = (BYTE)(irq & 7u);
    BYTE bit = (BYTE)(1u << line);
    p->irq_lines &= (BYTE)(~bit);
    if (p->level_triggered || (p->elcr & bit)) {
        p->irr &= (BYTE)(~bit);
    }
    if (irq >= 8u) {
        pic_update_cascade();
    }
}

WASM_EXPORT BYTE pic_has_interrupt(void) {
    pic_update_cascade();
    return (BYTE)((pic_chip_pending_irq(&g_pic.master) >= 0) ? 1u : 0u);
}

/* Peek the next interrupt vector without acknowledging it. Returns -1 if none. */
WASM_EXPORT INT32 pic_peek_vector(void) {
    pic_update_cascade();
    INT32 m_irq = pic_chip_pending_irq(&g_pic.master);
    if (m_irq < 0) {
        return -1;
    }
    if (m_irq == (INT32)PIC_CASCADE_IRQ) {
        INT32 s_irq = pic_chip_pending_irq(&g_pic.slave);
        if (s_irq >= 0) {
            return (INT32)(g_pic.slave.vector_base + (BYTE)s_irq);
        }
        return (INT32)(g_pic.slave.vector_base + 7u); /* Spurious IRQ15 */
    }
    return (INT32)(g_pic.master.vector_base + (BYTE)m_irq);
}

/* Acknowledge the highest-priority pending interrupt and return its vector (0..255),
 * or -1 if no unmasked interrupt is pending. */
WASM_EXPORT INT32 pic_acknowledge_interrupt(void) {
    pic_update_cascade();
    if (pic_chip_pending_irq(&g_pic.master) < 0) {
        return -1;
    }
    BYTE m_irq = pic_chip_ack(&g_pic.master);
    if (m_irq == PIC_CASCADE_IRQ) {
        BYTE s_irq = pic_chip_ack(&g_pic.slave);
        pic_update_cascade();
        return (INT32)(g_pic.slave.vector_base + s_irq);
    }
    return (INT32)(g_pic.master.vector_base + m_irq);
}

WASM_EXPORT BYTE pic_get_irr(BYTE chip) {
    return (chip == 0u) ? g_pic.master.irr : g_pic.slave.irr;
}

WASM_EXPORT BYTE pic_get_isr(BYTE chip) {
    return (chip == 0u) ? g_pic.master.isr : g_pic.slave.isr;
}

WASM_EXPORT BYTE pic_get_imr(BYTE chip) {
    return (chip == 0u) ? g_pic.master.imr : g_pic.slave.imr;
}

WASM_EXPORT BYTE pic_get_vector_base(BYTE chip) {
    return (chip == 0u) ? g_pic.master.vector_base : g_pic.slave.vector_base;
}

/* ============================================================================
 * PART 3: Motorola MC146818 CMOS Real-Time Clock (RTC)
 * ============================================================================ */

#define RTC_PORT_INDEX                  0x70u
#define RTC_PORT_DATA                   0x71u
#define RTC_RAM_SIZE                    128u

#define RTC_REG_SECONDS                 0x00u
#define RTC_REG_SECONDS_ALARM           0x01u
#define RTC_REG_MINUTES                 0x02u
#define RTC_REG_MINUTES_ALARM           0x03u
#define RTC_REG_HOURS                   0x04u
#define RTC_REG_HOURS_ALARM             0x05u
#define RTC_REG_DOW                     0x06u
#define RTC_REG_DAY                     0x07u
#define RTC_REG_MONTH                   0x08u
#define RTC_REG_YEAR                    0x09u
#define RTC_REG_STATUS_A                0x0Au
#define RTC_REG_STATUS_B                0x0Bu
#define RTC_REG_STATUS_C                0x0Cu
#define RTC_REG_STATUS_D                0x0Du
#define RTC_REG_CHECKSUM_HI             0x2Eu
#define RTC_REG_CHECKSUM_LO             0x2Fu
#define RTC_REG_CENTURY                 0x32u

#define RTC_STAT_A_UIP                  0x80u
#define RTC_STAT_A_RS_MASK              0x0Fu

#define RTC_STAT_B_SET                  0x80u
#define RTC_STAT_B_PIE                  0x40u
#define RTC_STAT_B_AIE                  0x20u
#define RTC_STAT_B_UIE                  0x10u
#define RTC_STAT_B_SQWE                 0x08u
#define RTC_STAT_B_DM                   0x04u /* 1=binary, 0=BCD */
#define RTC_STAT_B_24H                  0x02u /* 1=24h, 0=12h */
#define RTC_STAT_B_DSE                  0x01u

#define RTC_STAT_C_IRQF                 0x80u
#define RTC_STAT_C_PF                   0x40u
#define RTC_STAT_C_AF                   0x20u
#define RTC_STAT_C_UF                   0x10u

#define RTC_STAT_D_VRT                  0x80u

typedef struct {
    BYTE ram[RTC_RAM_SIZE];
    BYTE index;
    BYTE nmi_disabled;
    BYTE irq_pending;
} RtcState;

static RtcState g_rtc;

WASM_EXPORT BYTE rtc_bin_to_bcd(BYTE val) {
    BYTE tens = (BYTE)((val / 10u) % 10u);
    BYTE ones = (BYTE)(val % 10u);
    return (BYTE)((tens << 4) | ones);
}

WASM_EXPORT BYTE rtc_bcd_to_bin(BYTE val) {
    return (BYTE)(((val >> 4) & 0x0Fu) * 10u + (val & 0x0Fu));
}

INTERNAL BYTE rtc_is_binary(void) {
    return (BYTE)((g_rtc.ram[RTC_REG_STATUS_B] & RTC_STAT_B_DM) ? 1u : 0u);
}

INTERNAL BYTE rtc_is_24h(void) {
    return (BYTE)((g_rtc.ram[RTC_REG_STATUS_B] & RTC_STAT_B_24H) ? 1u : 0u);
}

INTERNAL BYTE rtc_decode(BYTE raw) {
    return rtc_is_binary() ? raw : rtc_bcd_to_bin(raw);
}

INTERNAL BYTE rtc_encode(BYTE bin) {
    return rtc_is_binary() ? bin : rtc_bin_to_bcd(bin);
}

INTERNAL BYTE rtc_is_leap_year(WORD year) {
    if ((year % 400u) == 0u) {
        return 1u;
    }
    if ((year % 100u) == 0u) {
        return 0u;
    }
    return (BYTE)(((year % 4u) == 0u) ? 1u : 0u);
}

INTERNAL BYTE rtc_days_in_month(WORD year, BYTE month) {
    static const BYTE mdays[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) {
        return 30u;
    }
    if (month == 2u && rtc_is_leap_year(year)) {
        return 29u;
    }
    return mdays[month - 1u];
}

/* Sakamoto's algorithm: returns 1=Sunday, 2=Monday, ..., 7=Saturday (MC146818 convention). */
INTERNAL BYTE rtc_compute_dow(WORD y, BYTE m, BYTE d) {
    static const BYTE t[12] = { 0u, 3u, 2u, 5u, 0u, 3u, 5u, 1u, 4u, 6u, 2u, 4u };
    DWORD yr = (DWORD)y;
    if (m < 3u) {
        yr -= 1u;
    }
    DWORD w = (yr + yr / 4u - yr / 100u + yr / 400u + (DWORD)t[m - 1u] + (DWORD)d) % 7u;
    return (BYTE)(w + 1u); /* 0=Sun -> 1=Sun .. 6=Sat -> 7=Sat */
}

INTERNAL BYTE rtc_decode_hour(BYTE raw) {
    if (rtc_is_24h()) {
        return rtc_decode(raw);
    }
    BYTE pm = (BYTE)((raw & 0x80u) ? 1u : 0u);
    BYTE h = rtc_decode((BYTE)(raw & 0x7Fu));
    if (h == 12u) {
        h = 0u;
    }
    return (BYTE)(h + (pm ? 12u : 0u));
}

INTERNAL BYTE rtc_encode_hour(BYTE hour24) {
    if (rtc_is_24h()) {
        return rtc_encode((BYTE)(hour24 % 24u));
    }
    BYTE h = (BYTE)(hour24 % 24u);
    BYTE pm = (BYTE)((h >= 12u) ? 0x80u : 0x00u);
    BYTE h12 = (BYTE)(h % 12u);
    if (h12 == 0u) {
        h12 = 12u;
    }
    return (BYTE)(rtc_encode(h12) | pm);
}

INTERNAL void rtc_check_irqf(void) {
    BYTE b = g_rtc.ram[RTC_REG_STATUS_B];
    BYTE c = g_rtc.ram[RTC_REG_STATUS_C];
    BYTE fire = 0u;
    if ((b & RTC_STAT_B_PIE) && (c & RTC_STAT_C_PF)) {
        fire = 1u;
    }
    if ((b & RTC_STAT_B_AIE) && (c & RTC_STAT_C_AF)) {
        fire = 1u;
    }
    if ((b & RTC_STAT_B_UIE) && (c & RTC_STAT_C_UF)) {
        fire = 1u;
    }
    if (fire) {
        g_rtc.ram[RTC_REG_STATUS_C] |= RTC_STAT_C_IRQF;
        g_rtc.irq_pending = 1u;
    } else {
        g_rtc.ram[RTC_REG_STATUS_C] &= (BYTE)(~RTC_STAT_C_IRQF);
        g_rtc.irq_pending = 0u;
    }
}

INTERNAL BYTE rtc_alarm_match(BYTE cur, BYTE alarm) {
    /* MC146818 "don't care" code: bits 7..6 == 11 (0xC0..0xFF) */
    if ((alarm & 0xC0u) == 0xC0u) {
        return 1u;
    }
    return (BYTE)(cur == alarm ? 1u : 0u);
}

WASM_EXPORT void rtc_update_checksum(void) {
    WORD sum = 0u;
    BYTE i;
    for (i = 0x10u; i <= 0x2Du; i++) {
        sum = (WORD)(sum + (WORD)g_rtc.ram[i]);
    }
    g_rtc.ram[RTC_REG_CHECKSUM_HI] = (BYTE)((sum >> 8) & 0xFFu);
    g_rtc.ram[RTC_REG_CHECKSUM_LO] = (BYTE)(sum & 0xFFu);
}

WASM_EXPORT void rtc_reset(void) {
    hw_memzero(&g_rtc, sizeof(g_rtc));
    g_rtc.ram[RTC_REG_STATUS_A] = 0x26u; /* 32.768 kHz divider, 1024 Hz periodic rate */
    g_rtc.ram[RTC_REG_STATUS_B] = RTC_STAT_B_24H; /* BCD mode, 24-hour clock */
    g_rtc.ram[RTC_REG_STATUS_C] = 0x00u;
    g_rtc.ram[RTC_REG_STATUS_D] = RTC_STAT_D_VRT; /* Battery valid */
    /* Default power-on epoch: 2026-01-01 00:00:00 (Thursday = 5) */
    g_rtc.ram[RTC_REG_CENTURY] = 0x20u;
    g_rtc.ram[RTC_REG_YEAR]    = 0x26u;
    g_rtc.ram[RTC_REG_MONTH]   = 0x01u;
    g_rtc.ram[RTC_REG_DAY]     = 0x01u;
    g_rtc.ram[RTC_REG_DOW]     = 0x05u;
    g_rtc.ram[RTC_REG_HOURS]   = 0x00u;
    g_rtc.ram[RTC_REG_MINUTES] = 0x00u;
    g_rtc.ram[RTC_REG_SECONDS] = 0x00u;
    rtc_update_checksum();
}

WASM_EXPORT void rtc_set_datetime(
    WORD year, BYTE month, BYTE day,
    BYTE hour, BYTE minute, BYTE second, BYTE dow
) {
    if (month < 1u) month = 1u;
    if (month > 12u) month = 12u;
    BYTE maxd = rtc_days_in_month(year, month);
    if (day < 1u) day = 1u;
    if (day > maxd) day = maxd;
    hour = (BYTE)(hour % 24u);
    minute = (BYTE)(minute % 60u);
    second = (BYTE)(second % 60u);
    if (dow < 1u || dow > 7u) {
        dow = rtc_compute_dow(year, month, day);
    }

    BYTE century = (BYTE)(year / 100u);
    BYTE yr2     = (BYTE)(year % 100u);

    g_rtc.ram[RTC_REG_CENTURY] = rtc_encode(century);
    g_rtc.ram[RTC_REG_YEAR]    = rtc_encode(yr2);
    g_rtc.ram[RTC_REG_MONTH]   = rtc_encode(month);
    g_rtc.ram[RTC_REG_DAY]     = rtc_encode(day);
    g_rtc.ram[RTC_REG_DOW]     = rtc_encode(dow);
    g_rtc.ram[RTC_REG_HOURS]   = rtc_encode_hour(hour);
    g_rtc.ram[RTC_REG_MINUTES] = rtc_encode(minute);
    g_rtc.ram[RTC_REG_SECONDS] = rtc_encode(second);
}

WASM_EXPORT WORD rtc_get_year(void) {
    BYTE cen = rtc_decode(g_rtc.ram[RTC_REG_CENTURY]);
    BYTE yr  = rtc_decode(g_rtc.ram[RTC_REG_YEAR]);
    return (WORD)((WORD)cen * 100u + (WORD)yr);
}

WASM_EXPORT BYTE rtc_get_month(void) {
    return rtc_decode(g_rtc.ram[RTC_REG_MONTH]);
}

WASM_EXPORT BYTE rtc_get_day(void) {
    return rtc_decode(g_rtc.ram[RTC_REG_DAY]);
}

WASM_EXPORT BYTE rtc_get_dow(void) {
    return rtc_decode(g_rtc.ram[RTC_REG_DOW]);
}

WASM_EXPORT BYTE rtc_get_hour(void) {
    return rtc_decode_hour(g_rtc.ram[RTC_REG_HOURS]);
}

WASM_EXPORT BYTE rtc_get_minute(void) {
    return rtc_decode(g_rtc.ram[RTC_REG_MINUTES]);
}

WASM_EXPORT BYTE rtc_get_second(void) {
    return rtc_decode(g_rtc.ram[RTC_REG_SECONDS]);
}

WASM_EXPORT void rtc_write_port(DWORD port, BYTE val) {
    if (port == RTC_PORT_INDEX) {
        g_rtc.nmi_disabled = (BYTE)((val & 0x80u) ? 1u : 0u);
        g_rtc.index = (BYTE)(val & 0x7Fu);
        return;
    }
    if (port == RTC_PORT_DATA) {
        BYTE idx = g_rtc.index;
        switch (idx) {
        case RTC_REG_STATUS_A:
            /* Bit 7 (UIP) is read-only */
            g_rtc.ram[idx] = (BYTE)((g_rtc.ram[idx] & RTC_STAT_A_UIP) | (val & 0x7Fu));
            break;
        case RTC_REG_STATUS_B:
            g_rtc.ram[idx] = val;
            rtc_check_irqf();
            break;
        case RTC_REG_STATUS_C:
        case RTC_REG_STATUS_D:
            /* Read-only registers */
            break;
        default:
            g_rtc.ram[idx] = val;
            break;
        }
    }
}

WASM_EXPORT BYTE rtc_read_port(DWORD port) {
    if (port == RTC_PORT_INDEX) {
        return (BYTE)((g_rtc.nmi_disabled ? 0x80u : 0x00u) | (g_rtc.index & 0x7Fu));
    }
    if (port == RTC_PORT_DATA) {
        BYTE idx = g_rtc.index;
        BYTE val = g_rtc.ram[idx];
        if (idx == RTC_REG_STATUS_C) {
            /* Reading Status C clears all interrupt flags */
            g_rtc.ram[RTC_REG_STATUS_C] = 0x00u;
            g_rtc.irq_pending = 0u;
        } else if (idx == RTC_REG_STATUS_D) {
            val |= RTC_STAT_D_VRT;
        }
        return val;
    }
    return 0xFFu;
}

WASM_EXPORT BYTE rtc_ram_read(BYTE addr) {
    if (addr >= RTC_RAM_SIZE) {
        return 0xFFu;
    }
    return g_rtc.ram[addr];
}

WASM_EXPORT void rtc_ram_write(BYTE addr, BYTE val) {
    if (addr >= RTC_RAM_SIZE) {
        return;
    }
    g_rtc.ram[addr] = val;
}

WASM_EXPORT BYTE rtc_get_nmi_disabled(void) {
    return g_rtc.nmi_disabled;
}

WASM_EXPORT BYTE rtc_get_irq_pending(void) {
    return g_rtc.irq_pending;
}

WASM_EXPORT DWORD rtc_get_periodic_hz(void) {
    BYTE rs = (BYTE)(g_rtc.ram[RTC_REG_STATUS_A] & RTC_STAT_A_RS_MASK);
    if (rs == 0u) {
        return 0u;
    }
    /* MC146818: RS=1 -> 256Hz, RS=2 -> 128Hz, RS=3 -> 8192Hz, RS=4..15 -> 32768 >> (rs - 1) */
    if (rs == 1u) {
        return 256u;
    }
    if (rs == 2u) {
        return 128u;
    }
    return 32768u >> (rs - 1u);
}

WASM_EXPORT void rtc_tick_periodic(void) {
    g_rtc.ram[RTC_REG_STATUS_C] |= RTC_STAT_C_PF;
    rtc_check_irqf();
}

/* Advance the MC146818 calendar clock by 1 second.
 * Returns 1 if IRQF is active after the update, else 0. */
WASM_EXPORT BYTE rtc_tick_second(void) {
    if (g_rtc.ram[RTC_REG_STATUS_B] & RTC_STAT_B_SET) {
        return g_rtc.irq_pending;
    }

    WORD year  = rtc_get_year();
    BYTE month = rtc_get_month();
    BYTE day   = rtc_get_day();
    BYTE dow   = rtc_get_dow();
    BYTE hour  = rtc_get_hour();
    BYTE min   = rtc_get_minute();
    BYTE sec   = rtc_get_second();

    sec++;
    if (sec >= 60u) {
        sec = 0u;
        min++;
        if (min >= 60u) {
            min = 0u;
            hour++;
            if (hour >= 24u) {
                hour = 0u;
                dow = (BYTE)((dow % 7u) + 1u);
                day++;
                if (day > rtc_days_in_month(year, month)) {
                    day = 1u;
                    month++;
                    if (month > 12u) {
                        month = 1u;
                        year++;
                    }
                }
            }
        }
    }

    rtc_set_datetime(year, month, day, hour, min, sec, dow);

    /* Update-ended flag */
    g_rtc.ram[RTC_REG_STATUS_C] |= RTC_STAT_C_UF;

    /* Alarm check */
    if (rtc_alarm_match(g_rtc.ram[RTC_REG_SECONDS], g_rtc.ram[RTC_REG_SECONDS_ALARM]) &&
        rtc_alarm_match(g_rtc.ram[RTC_REG_MINUTES], g_rtc.ram[RTC_REG_MINUTES_ALARM]) &&
        rtc_alarm_match(g_rtc.ram[RTC_REG_HOURS],   g_rtc.ram[RTC_REG_HOURS_ALARM])) {
        g_rtc.ram[RTC_REG_STATUS_C] |= RTC_STAT_C_AF;
    }

    rtc_check_irqf();
    return g_rtc.irq_pending;
}

/* ============================================================================
 * PART 4: Unified Platform Helpers
 * ============================================================================ */

WASM_EXPORT DWORD pit_rtc_pic_version(void) {
    return PIT_RTC_PIC_VERSION;
}

WASM_EXPORT void *pit_rtc_pic_scratch_ptr(void) {
    return (void *)g_scratch;
}

WASM_EXPORT void *rtc_get_ram_ptr(void) {
    return (void *)g_rtc.ram;
}

WASM_EXPORT void pc_hw_reset_all(void) {
    hw_memzero(g_scratch, sizeof(g_scratch));
    pit_reset();
    pic_reset();
    rtc_reset();
}

WASM_EXPORT BYTE pc_hw_read_port(DWORD port) {
    if (port >= PIT_PORT_CH0 && port <= PIT_PORT_CMD) {
        return pit_read_port(port);
    }
    if (port == PIC1_CMD || port == PIC1_DATA ||
        port == PIC2_CMD || port == PIC2_DATA ||
        port == PIC1_ELCR || port == PIC2_ELCR) {
        return pic_read_port(port);
    }
    if (port == RTC_PORT_INDEX || port == RTC_PORT_DATA) {
        return rtc_read_port(port);
    }
    return 0xFFu;
}

WASM_EXPORT void pc_hw_write_port(DWORD port, BYTE val) {
    if (port >= PIT_PORT_CH0 && port <= PIT_PORT_CMD) {
        pit_write_port(port, val);
        return;
    }
    if (port == PIC1_CMD || port == PIC1_DATA ||
        port == PIC2_CMD || port == PIC2_DATA ||
        port == PIC1_ELCR || port == PIC2_ELCR) {
        pic_write_port(port, val);
        return;
    }
    if (port == RTC_PORT_INDEX || port == RTC_PORT_DATA) {
        rtc_write_port(port, val);
    }
}
