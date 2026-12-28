/*
 * Standalone freestanding wasm32 IBM PC peripheral register state machines:
 *   1. IEEE 1284 Parallel Port (LPT1, I/O ports 0x378..0x37A)
 *      - 0x378 Data register (output latch / bidirectional input)
 *      - 0x379 Status register (BUSY, ACK, PE, SLCT, ERR, /IRQ)
 *      - 0x37A Control register (STROBE, AUTOLF, INIT, SLCTIN, IRQEN, DIR)
 *      - Rising-edge STROBE pulse capture into a static FIFO ring buffer
 *   2. PC Gameport / Joystick (I/O port 0x201)
 *      - Write triggers one-shot RC decay timers on 4 analog axes (0..3)
 *      - Axis values 0..255 map linearly to 24..1124 us RC discharge
 *      - 4 active-low digital button bits (bits 4..7)
 *   3. PC Speaker / Port 0x61 (PPI Port B + PIT Channel 2 gate)
 *      - Bit 0: PIT ch2 gate enable (read/write)
 *      - Bit 1: Speaker data enable (read/write)
 *      - Bit 4: RAM refresh toggle (toggles on each read of 0x61)
 *      - Bit 5: PIT ch2 output state (read-only)
 *      - PIT ch2 divisor (port 0x42 latch or direct setter), frequency Hz,
 *        and signed 16-bit / unsigned 8-bit square-wave PCM sample helpers
 *
 * Repository origins:
 *   - src/dos/memory.ts (port 0x61 PPI / PC speaker / refresh toggle)
 *   - rust/crates/vibe-dev/src/memory.rs (port 0x61 read/write state)
 *   - IBM PC Technical Reference: Parallel Printer Adapter (0x378..0x37A),
 *     Game Control Adapter (0x201), System Board Port B (0x61) & i8253/8254
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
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
typedef int16_t  INT16;
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

#define LPT_GP_VERSION          0x00010000u

/* ---- I/O port numbers ---- */

#define PORT_PIT_CH2            0x42u
#define PORT_SPEAKER_61         0x61u
#define PORT_GAMEPORT           0x201u
#define PORT_LPT1_DATA          0x378u
#define PORT_LPT1_STATUS        0x379u
#define PORT_LPT1_CONTROL       0x37Au

/* ---- LPT1 (IEEE 1284) constants ---- */

/* Status register (0x379, read-only).
 * On IBM PC hardware, BUSY (bit 7), ACK (bit 6), ERR (bit 3), and /IRQ
 * (bit 2) are active-low at the connector or register; bit 7 is inverted
 * by the hardware so 1 means not busy (ready). */
#define LPT_ST_RESERVED_MASK    0x03u
#define LPT_ST_IRQ_N            0x04u /* 0 = IRQ pending, 1 = idle */
#define LPT_ST_ERR_N            0x08u /* 0 = error, 1 = no error */
#define LPT_ST_SLCT             0x10u /* 1 = printer selected / online */
#define LPT_ST_PE               0x20u /* 1 = paper out (end) */
#define LPT_ST_ACK_N            0x40u /* 0 = ACK pulse asserted, 1 = idle */
#define LPT_ST_BUSY_N           0x80u /* 1 = ready (not busy), 0 = busy */

#define LPT_ST_DEFAULT          (LPT_ST_BUSY_N | LPT_ST_ACK_N | LPT_ST_SLCT | \
                                 LPT_ST_ERR_N | LPT_ST_IRQ_N | LPT_ST_RESERVED_MASK)

/* Control register (0x37A, read/write). */
#define LPT_CTL_STROBE          0x01u /* Rising edge latches data into FIFO */
#define LPT_CTL_AUTOLF          0x02u /* Auto linefeed */
#define LPT_CTL_INIT            0x04u /* 0 = reset printer, 1 = normal */
#define LPT_CTL_SLCTIN          0x08u /* Select printer */
#define LPT_CTL_IRQEN           0x10u /* Enable IRQ7 on ACK falling edge */
#define LPT_CTL_DIR             0x20u /* 0 = output, 1 = bidirectional input */
#define LPT_CTL_MASK            0x3Fu

#define LPT_FIFO_CAP            4096u /* Power of 2 for cheap masking */
#define LPT_FIFO_MASK           (LPT_FIFO_CAP - 1u)

/* ---- Gameport (0x201) constants ---- */

#define GP_NUM_AXES             4u
#define GP_NUM_BUTTONS          4u
#define GP_DECAY_MIN_US         24u
#define GP_DECAY_SPAN_US        1100u /* 24 + 1100 = 1124 us at axis=255 */

/* ---- PC Speaker / Port 0x61 / PIT ch2 constants ---- */

#define SPK_P61_PIT2_GATE       0x01u /* R/W: PIT channel 2 gate enable */
#define SPK_P61_DATA_EN         0x02u /* R/W: Speaker data enable */
#define SPK_P61_PARITY_DIS      0x04u /* R/W: Parity check disable */
#define SPK_P61_IOCHK_DIS       0x08u /* R/W: I/O channel check disable */
#define SPK_P61_REFRESH         0x10u /* RO:  RAM refresh toggle */
#define SPK_P61_PIT2_OUT        0x20u /* RO:  PIT channel 2 output */
#define SPK_P61_IOCHK           0x40u /* RO:  I/O channel check status */
#define SPK_P61_PARITY_ERR      0x80u /* RO:  Parity error status */
#define SPK_P61_RW_MASK         0x0Fu

#define PIT_CLOCK_HZ            1193182u
#define PIT_MODE_TERM_COUNT     0u
#define PIT_MODE_RATE_GEN       2u
#define PIT_MODE_SQUARE_WAVE    3u

/* Snapshot wire format: 'L','G','S','1' + 64 bytes header = 68 bytes. */
#define LPT_GP_STATE_SIZE       68u
#define LPT_GP_MAGIC0           0x4Cu /* 'L' */
#define LPT_GP_MAGIC1           0x47u /* 'G' */
#define LPT_GP_MAGIC2           0x53u /* 'S' */
#define LPT_GP_MAGIC3           0x31u /* '1' */

/* ---- Static device state ---- */

typedef struct {
    BYTE data_out;
    BYTE data_in;
    BYTE status;
    BYTE control;
    BYTE irq_pending;
    BYTE ack_pulse_pending;
    DWORD strobe_count;
    DWORD init_count;
    DWORD fifo_head;
    DWORD fifo_tail;
    DWORD fifo_count;
    DWORD fifo_dropped;
    BYTE fifo[LPT_FIFO_CAP];
} LptState;

typedef struct {
    BYTE axes[GP_NUM_AXES];
    BYTE buttons_pressed; /* bit i = 1 means pressed (inverted on 0x201 read) */
    BYTE connected;       /* 1 = joystick attached */
    BYTE triggered;       /* 1 = RC one-shot decay active */
    DWORD trigger_us_lo;
    DWORD trigger_us_hi;
    DWORD now_us_lo;
    DWORD now_us_hi;
    DWORD decay_us[GP_NUM_AXES];
} GameportState;

typedef struct {
    BYTE port61;
    BYTE refresh_toggle;
    BYTE pit2_out;
    BYTE pit2_mode;
    BYTE pit2_latch_hi;   /* 0 = waiting for LSB, 1 = waiting for MSB */
    BYTE pit2_lsb_buf;
    WORD pit2_divisor;    /* 0 represents 65536 */
    DWORD pit2_counter;
    DWORD phase_acc;      /* Fixed-point phase accumulator for PCM output */
    DWORD read_count;
} SpeakerState;

static LptState g_lpt;
static GameportState g_gp;
static SpeakerState g_spk;
static BYTE g_initialized;

/* ---- Internal freestanding helpers (no libc imports) ---- */

INTERNAL void zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL QWORD gp_now_us(void) {
    return ((QWORD)g_gp.now_us_hi << 32) | (QWORD)g_gp.now_us_lo;
}

INTERNAL void gp_set_now(QWORD t) {
    g_gp.now_us_lo = (DWORD)(t & 0xFFFFFFFFu);
    g_gp.now_us_hi = (DWORD)(t >> 32);
}

INTERNAL QWORD gp_trigger_us(void) {
    return ((QWORD)g_gp.trigger_us_hi << 32) | (QWORD)g_gp.trigger_us_lo;
}

INTERNAL void gp_set_trigger(QWORD t) {
    g_gp.trigger_us_lo = (DWORD)(t & 0xFFFFFFFFu);
    g_gp.trigger_us_hi = (DWORD)(t >> 32);
}

INTERNAL DWORD calc_decay_us(BYTE axis_val) {
    /* Linear map: 0 -> 24 us, 255 -> 1124 us. */
    return GP_DECAY_MIN_US + (((DWORD)axis_val * GP_DECAY_SPAN_US) / 255u);
}

INTERNAL DWORD effective_pit_divisor(WORD raw_div) {
    return raw_div == 0u ? 65536u : (DWORD)raw_div;
}

INTERNAL void put_u16_le(BYTE *dst, WORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void put_u32_le(BYTE *dst, DWORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
    dst[2] = (BYTE)((v >> 16) & 0xFFu);
    dst[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL WORD get_u16_le(const BYTE *src) {
    return (WORD)((WORD)src[0] | ((WORD)src[1] << 8));
}

INTERNAL DWORD get_u32_le(const BYTE *src) {
    return (DWORD)src[0] |
           ((DWORD)src[1] << 8) |
           ((DWORD)src[2] << 16) |
           ((DWORD)src[3] << 24);
}

INTERNAL void lpt_fifo_push_byte(BYTE b) {
    if (g_lpt.fifo_count >= LPT_FIFO_CAP) {
        g_lpt.fifo_dropped++;
        return;
    }
    g_lpt.fifo[g_lpt.fifo_head] = b;
    g_lpt.fifo_head = (g_lpt.fifo_head + 1u) & LPT_FIFO_MASK;
    g_lpt.fifo_count++;
}

INTERNAL void lpt_raise_irq(void) {
    g_lpt.irq_pending = 1u;
    g_lpt.status &= (BYTE)(~LPT_ST_IRQ_N);
}

INTERNAL void lpt_reset_internal(void) {
    zero_bytes((BYTE *)&g_lpt, (DWORD)sizeof(g_lpt));
    g_lpt.status = LPT_ST_DEFAULT;
    g_lpt.control = LPT_CTL_INIT | LPT_CTL_SLCTIN;
}

INTERNAL void gp_reset_internal(void) {
    DWORD i;
    zero_bytes((BYTE *)&g_gp, (DWORD)sizeof(g_gp));
    g_gp.connected = 1u;
    for (i = 0u; i < GP_NUM_AXES; i++) {
        g_gp.axes[i] = 128u;
        g_gp.decay_us[i] = calc_decay_us(128u);
    }
}

INTERNAL void spk_reset_internal(void) {
    zero_bytes((BYTE *)&g_spk, (DWORD)sizeof(g_spk));
    g_spk.pit2_mode = PIT_MODE_SQUARE_WAVE;
    g_spk.pit2_divisor = 0x0533u; /* ~896 Hz BIOS beep default */
    g_spk.pit2_counter = (DWORD)g_spk.pit2_divisor;
    g_spk.pit2_out = 1u;
}

INTERNAL void ensure_init(void) {
    if (!g_initialized) {
        lpt_reset_internal();
        gp_reset_internal();
        spk_reset_internal();
        g_initialized = 1u;
    }
}

INTERNAL void spk_tick_pit2(DWORD ticks) {
    DWORD div;
    DWORD remaining;
    DWORD half;

    if (ticks == 0u) {
        return;
    }
    if ((g_spk.port61 & SPK_P61_PIT2_GATE) == 0u) {
        /* Gate low pauses counting; mode 3 output stays high. */
        if (g_spk.pit2_mode == PIT_MODE_SQUARE_WAVE ||
            g_spk.pit2_mode == PIT_MODE_RATE_GEN) {
            g_spk.pit2_out = 1u;
        }
        return;
    }

    div = effective_pit_divisor(g_spk.pit2_divisor);
    if (g_spk.pit2_counter == 0u || g_spk.pit2_counter > div) {
        g_spk.pit2_counter = div;
    }

    if (g_spk.pit2_mode == PIT_MODE_TERM_COUNT) {
        if (ticks >= g_spk.pit2_counter) {
            g_spk.pit2_counter = 0u;
            g_spk.pit2_out = 1u;
        } else {
            g_spk.pit2_counter -= ticks;
            g_spk.pit2_out = 0u;
        }
        return;
    }

    /* Rate generator (mode 2) and square wave (mode 3). */
    remaining = ticks % div;
    if (remaining >= g_spk.pit2_counter) {
        g_spk.pit2_counter = div - (remaining - g_spk.pit2_counter);
    } else {
        g_spk.pit2_counter -= remaining;
    }

    if (g_spk.pit2_mode == PIT_MODE_RATE_GEN) {
        g_spk.pit2_out = (g_spk.pit2_counter == 1u) ? 0u : 1u;
    } else {
        half = div >> 1;
        if (half == 0u) {
            g_spk.pit2_out = 1u;
        } else {
            g_spk.pit2_out = (g_spk.pit2_counter > half) ? 1u : 0u;
        }
    }
}

/* ---- Module lifecycle ---- */

WASM_EXPORT DWORD lpt_gp_version(void) {
    return LPT_GP_VERSION;
}

WASM_EXPORT void lpt_gp_init(void) {
    lpt_reset_internal();
    gp_reset_internal();
    spk_reset_internal();
    g_initialized = 1u;
}

WASM_EXPORT void lpt_gp_reset(void) {
    lpt_gp_init();
}

/* ---- LPT1 (IEEE 1284, 0x378..0x37A) ---- */

WASM_EXPORT void lpt_reset(void) {
    ensure_init();
    lpt_reset_internal();
}

WASM_EXPORT BYTE lpt_read_data(void) {
    ensure_init();
    if ((g_lpt.control & LPT_CTL_DIR) != 0u) {
        return g_lpt.data_in;
    }
    return g_lpt.data_out;
}

WASM_EXPORT void lpt_write_data(BYTE value) {
    ensure_init();
    g_lpt.data_out = value;
}

WASM_EXPORT BYTE lpt_read_status(void) {
    BYTE val;
    ensure_init();
    val = g_lpt.status;
    if (g_lpt.irq_pending != 0u) {
        val &= (BYTE)(~LPT_ST_IRQ_N);
    } else {
        val |= LPT_ST_IRQ_N;
    }
    return val;
}

WASM_EXPORT void lpt_set_status(BYTE value) {
    ensure_init();
    g_lpt.status = value;
    g_lpt.irq_pending = ((value & LPT_ST_IRQ_N) == 0u) ? 1u : 0u;
}

WASM_EXPORT void lpt_set_input_data(BYTE value) {
    ensure_init();
    g_lpt.data_in = value;
}

WASM_EXPORT BYTE lpt_read_control(void) {
    ensure_init();
    return (BYTE)(g_lpt.control & LPT_CTL_MASK);
}

WASM_EXPORT void lpt_write_control(BYTE value) {
    BYTE prev;
    BYTE next;
    ensure_init();
    prev = g_lpt.control;
    next = (BYTE)(value & LPT_CTL_MASK);
    g_lpt.control = next;

    /* Detect /INIT asserted low (bit 2 falling edge). */
    if ((prev & LPT_CTL_INIT) != 0u && (next & LPT_CTL_INIT) == 0u) {
        g_lpt.init_count++;
        g_lpt.status |= (LPT_ST_BUSY_N | LPT_ST_ACK_N | LPT_ST_SLCT | LPT_ST_ERR_N);
        g_lpt.status &= (BYTE)(~LPT_ST_PE);
        g_lpt.irq_pending = 0u;
        g_lpt.ack_pulse_pending = 0u;
    }

    /* Detect STROBE asserted (bit 0 rising edge) in output mode. */
    if ((prev & LPT_CTL_STROBE) == 0u && (next & LPT_CTL_STROBE) != 0u) {
        if ((next & LPT_CTL_DIR) == 0u) {
            lpt_fifo_push_byte(g_lpt.data_out);
            g_lpt.strobe_count++;
            g_lpt.ack_pulse_pending = 1u;
            if ((next & LPT_CTL_IRQEN) != 0u) {
                lpt_raise_irq();
            }
        }
    }
}

WASM_EXPORT void lpt_pulse_ack(BYTE active) {
    BYTE was_high;
    ensure_init();
    was_high = ((g_lpt.status & LPT_ST_ACK_N) != 0u) ? 1u : 0u;
    if (active != 0u) {
        g_lpt.status &= (BYTE)(~LPT_ST_ACK_N);
        if (was_high != 0u && (g_lpt.control & LPT_CTL_IRQEN) != 0u) {
            lpt_raise_irq();
        }
    } else {
        g_lpt.status |= LPT_ST_ACK_N;
    }
}

WASM_EXPORT BYTE lpt_irq_pending(void) {
    ensure_init();
    return g_lpt.irq_pending;
}

WASM_EXPORT void lpt_clear_irq(void) {
    ensure_init();
    g_lpt.irq_pending = 0u;
    g_lpt.status |= LPT_ST_IRQ_N;
}

WASM_EXPORT DWORD lpt_get_strobe_count(void) {
    ensure_init();
    return g_lpt.strobe_count;
}

WASM_EXPORT DWORD lpt_get_init_count(void) {
    ensure_init();
    return g_lpt.init_count;
}

WASM_EXPORT DWORD lpt_fifo_count(void) {
    ensure_init();
    return g_lpt.fifo_count;
}

WASM_EXPORT DWORD lpt_fifo_dropped(void) {
    ensure_init();
    return g_lpt.fifo_dropped;
}

WASM_EXPORT INT32 lpt_fifo_peek(void) {
    ensure_init();
    if (g_lpt.fifo_count == 0u) {
        return -1;
    }
    return (INT32)g_lpt.fifo[g_lpt.fifo_tail];
}

WASM_EXPORT INT32 lpt_fifo_pop(void) {
    BYTE b;
    ensure_init();
    if (g_lpt.fifo_count == 0u) {
        return -1;
    }
    b = g_lpt.fifo[g_lpt.fifo_tail];
    g_lpt.fifo_tail = (g_lpt.fifo_tail + 1u) & LPT_FIFO_MASK;
    g_lpt.fifo_count--;
    return (INT32)b;
}

WASM_EXPORT DWORD lpt_fifo_read(BYTE *out, DWORD max_len) {
    DWORD n;
    ensure_init();
    if (out == NULL || max_len == 0u) {
        return 0u;
    }
    n = 0u;
    while (n < max_len && g_lpt.fifo_count > 0u) {
        out[n] = g_lpt.fifo[g_lpt.fifo_tail];
        g_lpt.fifo_tail = (g_lpt.fifo_tail + 1u) & LPT_FIFO_MASK;
        g_lpt.fifo_count--;
        n++;
    }
    return n;
}

WASM_EXPORT void lpt_fifo_clear(void) {
    ensure_init();
    g_lpt.fifo_head = 0u;
    g_lpt.fifo_tail = 0u;
    g_lpt.fifo_count = 0u;
    g_lpt.fifo_dropped = 0u;
}

/* ---- PC Gameport / Joystick (0x201) ---- */

WASM_EXPORT void gameport_reset(void) {
    ensure_init();
    gp_reset_internal();
}

WASM_EXPORT DWORD gameport_axis_decay_us(BYTE axis_val) {
    return calc_decay_us(axis_val);
}

WASM_EXPORT void gameport_set_connected(BYTE connected) {
    ensure_init();
    g_gp.connected = (connected != 0u) ? 1u : 0u;
}

WASM_EXPORT BYTE gameport_is_connected(void) {
    ensure_init();
    return g_gp.connected;
}

WASM_EXPORT void gameport_set_axis(BYTE axis, BYTE value) {
    ensure_init();
    if (axis >= GP_NUM_AXES) {
        return;
    }
    g_gp.axes[axis] = value;
    g_gp.decay_us[axis] = calc_decay_us(value);
}

WASM_EXPORT BYTE gameport_get_axis(BYTE axis) {
    ensure_init();
    if (axis >= GP_NUM_AXES) {
        return 0u;
    }
    return g_gp.axes[axis];
}

WASM_EXPORT void gameport_set_button(BYTE btn, BYTE pressed) {
    BYTE bit;
    ensure_init();
    if (btn >= GP_NUM_BUTTONS) {
        return;
    }
    bit = (BYTE)(1u << btn);
    if (pressed != 0u) {
        g_gp.buttons_pressed |= bit;
    } else {
        g_gp.buttons_pressed &= (BYTE)(~bit);
    }
}

WASM_EXPORT void gameport_set_buttons_mask(BYTE pressed_mask) {
    ensure_init();
    g_gp.buttons_pressed = (BYTE)(pressed_mask & 0x0Fu);
}

WASM_EXPORT BYTE gameport_get_buttons_mask(void) {
    ensure_init();
    return (BYTE)(g_gp.buttons_pressed & 0x0Fu);
}

WASM_EXPORT void gameport_set_time_us(DWORD lo, DWORD hi) {
    ensure_init();
    g_gp.now_us_lo = lo;
    g_gp.now_us_hi = hi;
}

WASM_EXPORT void gameport_advance_us(DWORD delta_us) {
    ensure_init();
    gp_set_now(gp_now_us() + (QWORD)delta_us);
}

WASM_EXPORT DWORD gameport_get_time_us_lo(void) {
    ensure_init();
    return g_gp.now_us_lo;
}

WASM_EXPORT DWORD gameport_get_time_us_hi(void) {
    ensure_init();
    return g_gp.now_us_hi;
}

WASM_EXPORT void gameport_write(BYTE value) {
    (void)value;
    ensure_init();
    g_gp.triggered = 1u;
    gp_set_trigger(gp_now_us());
}

WASM_EXPORT BYTE gameport_read(void) {
    BYTE out;
    QWORD now;
    QWORD start;
    QWORD elapsed;
    DWORD i;

    ensure_init();

    /* Buttons are active-low in bits 4..7 (0 = pressed, 1 = released). */
    out = (BYTE)((~g_gp.buttons_pressed & 0x0Fu) << 4);

    if (g_gp.connected != 0u && g_gp.triggered != 0u) {
        now = gp_now_us();
        start = gp_trigger_us();
        elapsed = (now >= start) ? (now - start) : 0u;
        for (i = 0u; i < GP_NUM_AXES; i++) {
            if (elapsed < (QWORD)g_gp.decay_us[i]) {
                out |= (BYTE)(1u << i);
            }
        }
        /* Clear triggered flag once all 4 one-shots have discharged. */
        if ((out & 0x0Fu) == 0u) {
            g_gp.triggered = 0u;
        }
    }

    return out;
}

/* ---- PC Speaker / Port 0x61 / PIT Channel 2 ---- */

WASM_EXPORT void speaker_reset(void) {
    ensure_init();
    spk_reset_internal();
}

WASM_EXPORT void speaker_write_port61(BYTE value) {
    BYTE prev;
    ensure_init();
    prev = g_spk.port61;
    g_spk.port61 = (BYTE)(value & SPK_P61_RW_MASK);

    /* Rising edge of PIT2 gate reloads the channel 2 counter. */
    if ((prev & SPK_P61_PIT2_GATE) == 0u && (g_spk.port61 & SPK_P61_PIT2_GATE) != 0u) {
        g_spk.pit2_counter = effective_pit_divisor(g_spk.pit2_divisor);
    }
    if ((g_spk.port61 & SPK_P61_PIT2_GATE) == 0u) {
        if (g_spk.pit2_mode == PIT_MODE_TERM_COUNT) {
            g_spk.pit2_out = 0u;
        } else {
            g_spk.pit2_out = 1u;
        }
    }
}

WASM_EXPORT BYTE speaker_read_port61(void) {
    BYTE out2;
    ensure_init();
    g_spk.refresh_toggle ^= SPK_P61_REFRESH;
    g_spk.read_count++;
    if ((g_spk.port61 & SPK_P61_PIT2_GATE) != 0u) {
        /* Matches src/dos/memory.ts: advance PIT ch2 on port 0x61 polls. */
        spk_tick_pit2(17u);
    }
    out2 = (g_spk.pit2_out != 0u) ? SPK_P61_PIT2_OUT : 0u;
    return (BYTE)((g_spk.port61 & SPK_P61_RW_MASK) | g_spk.refresh_toggle | out2);
}

WASM_EXPORT void speaker_set_pit2_divisor(WORD divisor) {
    ensure_init();
    g_spk.pit2_divisor = divisor;
    g_spk.pit2_counter = effective_pit_divisor(divisor);
    g_spk.pit2_latch_hi = 0u;
}

WASM_EXPORT WORD speaker_get_pit2_divisor(void) {
    ensure_init();
    return g_spk.pit2_divisor;
}

WASM_EXPORT void speaker_write_port42(BYTE value) {
    WORD next_div;
    ensure_init();
    if (g_spk.pit2_latch_hi == 0u) {
        g_spk.pit2_lsb_buf = value;
        g_spk.pit2_latch_hi = 1u;
    } else {
        next_div = (WORD)((WORD)g_spk.pit2_lsb_buf | ((WORD)value << 8));
        g_spk.pit2_divisor = next_div;
        g_spk.pit2_counter = effective_pit_divisor(next_div);
        g_spk.pit2_latch_hi = 0u;
    }
}

WASM_EXPORT void speaker_set_pit2_mode(BYTE mode) {
    ensure_init();
    g_spk.pit2_mode = (BYTE)(mode & 0x07u);
    if (g_spk.pit2_mode == PIT_MODE_TERM_COUNT) {
        g_spk.pit2_out = 0u;
    } else {
        g_spk.pit2_out = 1u;
    }
}

WASM_EXPORT BYTE speaker_get_pit2_mode(void) {
    ensure_init();
    return g_spk.pit2_mode;
}

WASM_EXPORT void speaker_advance_pit_ticks(DWORD ticks) {
    ensure_init();
    spk_tick_pit2(ticks);
}

WASM_EXPORT void speaker_advance_us(DWORD delta_us) {
    QWORD ticks;
    ensure_init();
    ticks = ((QWORD)delta_us * (QWORD)PIT_CLOCK_HZ) / 1000000u;
    if (ticks > 0xFFFFFFFFu) {
        ticks = 0xFFFFFFFFu;
    }
    spk_tick_pit2((DWORD)ticks);
}

WASM_EXPORT BYTE speaker_is_enabled(void) {
    ensure_init();
    return ((g_spk.port61 & (SPK_P61_PIT2_GATE | SPK_P61_DATA_EN)) ==
            (SPK_P61_PIT2_GATE | SPK_P61_DATA_EN)) ? 1u : 0u;
}

WASM_EXPORT DWORD speaker_get_freq_hz(void) {
    DWORD div;
    ensure_init();
    if (speaker_is_enabled() == 0u) {
        return 0u;
    }
    div = effective_pit_divisor(g_spk.pit2_divisor);
    return (PIT_CLOCK_HZ + (div >> 1)) / div;
}

WASM_EXPORT DWORD speaker_get_freq_millihz(void) {
    DWORD div;
    QWORD mhz;
    ensure_init();
    if (speaker_is_enabled() == 0u) {
        return 0u;
    }
    div = effective_pit_divisor(g_spk.pit2_divisor);
    mhz = ((QWORD)PIT_CLOCK_HZ * 1000u) / (QWORD)div;
    return (DWORD)mhz;
}

WASM_EXPORT INT16 speaker_next_sample_s16(DWORD sample_rate, WORD amplitude) {
    DWORD freq_hz;
    DWORD amp;
    ensure_init();
    if (sample_rate == 0u) {
        return 0;
    }
    if ((g_spk.port61 & SPK_P61_DATA_EN) == 0u) {
        return 0;
    }
    amp = (amplitude > 32767u) ? 32767u : (DWORD)amplitude;
    if ((g_spk.port61 & SPK_P61_PIT2_GATE) == 0u) {
        return (INT16)(g_spk.pit2_out != 0u ? (INT32)amp : -(INT32)amp);
    }

    freq_hz = speaker_get_freq_hz();
    if (freq_hz == 0u) {
        return 0;
    }
    g_spk.phase_acc += freq_hz;
    if (g_spk.phase_acc >= sample_rate) {
        g_spk.phase_acc %= sample_rate;
    }
    return (g_spk.phase_acc < (sample_rate >> 1)) ? (INT16)amp : (INT16)(-(INT32)amp);
}

WASM_EXPORT DWORD speaker_render_pcm_s16(
    INT16 *out,
    DWORD sample_count,
    DWORD sample_rate,
    WORD amplitude
) {
    DWORD i;
    ensure_init();
    if (out == NULL || sample_count == 0u || sample_rate == 0u) {
        return 0u;
    }
    for (i = 0u; i < sample_count; i++) {
        out[i] = speaker_next_sample_s16(sample_rate, amplitude);
    }
    return sample_count;
}

WASM_EXPORT DWORD speaker_render_pcm_u8(
    BYTE *out,
    DWORD sample_count,
    DWORD sample_rate,
    BYTE amplitude
) {
    DWORD i;
    DWORD amp;
    INT32 s;
    ensure_init();
    if (out == NULL || sample_count == 0u || sample_rate == 0u) {
        return 0u;
    }
    amp = (amplitude > 127u) ? 127u : (DWORD)amplitude;
    for (i = 0u; i < sample_count; i++) {
        s = (INT32)speaker_next_sample_s16(sample_rate, (WORD)amp);
        out[i] = (BYTE)(128 + s);
    }
    return sample_count;
}

WASM_EXPORT void speaker_reset_phase(void) {
    ensure_init();
    g_spk.phase_acc = 0u;
}

/* ---- Unified I/O port dispatch ---- */

WASM_EXPORT BYTE lpt_gp_in8(WORD port) {
    ensure_init();
    switch (port) {
    case PORT_SPEAKER_61:
        return speaker_read_port61();
    case PORT_GAMEPORT:
        return gameport_read();
    case PORT_LPT1_DATA:
        return lpt_read_data();
    case PORT_LPT1_STATUS:
        return lpt_read_status();
    case PORT_LPT1_CONTROL:
        return lpt_read_control();
    default:
        return 0xFFu;
    }
}

WASM_EXPORT void lpt_gp_out8(WORD port, BYTE value) {
    ensure_init();
    switch (port) {
    case PORT_PIT_CH2:
        speaker_write_port42(value);
        break;
    case PORT_SPEAKER_61:
        speaker_write_port61(value);
        break;
    case PORT_GAMEPORT:
        gameport_write(value);
        break;
    case PORT_LPT1_DATA:
        lpt_write_data(value);
        break;
    case PORT_LPT1_CONTROL:
        lpt_write_control(value);
        break;
    default:
        break;
    }
}

/* ---- Binary snapshot save/restore ---- */

WASM_EXPORT DWORD lpt_gp_state_size(void) {
    return LPT_GP_STATE_SIZE;
}

WASM_EXPORT INT32 lpt_gp_save_state(BYTE *out, DWORD cap) {
    DWORD i;
    ensure_init();
    if (out == NULL || cap < LPT_GP_STATE_SIZE) {
        return -1;
    }
    out[0] = LPT_GP_MAGIC0;
    out[1] = LPT_GP_MAGIC1;
    out[2] = LPT_GP_MAGIC2;
    out[3] = LPT_GP_MAGIC3;

    /* LPT state (24 bytes, offsets 4..27). */
    out[4] = g_lpt.data_out;
    out[5] = g_lpt.data_in;
    out[6] = g_lpt.status;
    out[7] = g_lpt.control;
    out[8] = g_lpt.irq_pending;
    out[9] = g_lpt.ack_pulse_pending;
    out[10] = 0u;
    out[11] = 0u;
    put_u32_le(out + 12, g_lpt.strobe_count);
    put_u32_le(out + 16, g_lpt.init_count);
    put_u32_le(out + 20, g_lpt.fifo_count);
    put_u32_le(out + 24, g_lpt.fifo_dropped);

    /* Gameport state (24 bytes, offsets 28..51). */
    for (i = 0u; i < GP_NUM_AXES; i++) {
        out[28u + i] = g_gp.axes[i];
    }
    out[32] = g_gp.buttons_pressed;
    out[33] = g_gp.connected;
    out[34] = g_gp.triggered;
    out[35] = 0u;
    put_u32_le(out + 36, g_gp.trigger_us_lo);
    put_u32_le(out + 40, g_gp.trigger_us_hi);
    put_u32_le(out + 44, g_gp.now_us_lo);
    put_u32_le(out + 48, g_gp.now_us_hi);

    /* Speaker / PIT2 state (16 bytes, offsets 52..67). */
    out[52] = g_spk.port61;
    out[53] = g_spk.refresh_toggle;
    out[54] = g_spk.pit2_out;
    out[55] = g_spk.pit2_mode;
    out[56] = g_spk.pit2_latch_hi;
    out[57] = g_spk.pit2_lsb_buf;
    put_u16_le(out + 58, g_spk.pit2_divisor);
    put_u32_le(out + 60, g_spk.pit2_counter);
    put_u32_le(out + 64, g_spk.phase_acc);

    return (INT32)LPT_GP_STATE_SIZE;
}

WASM_EXPORT INT32 lpt_gp_load_state(const BYTE *in, DWORD len) {
    DWORD i;
    if (in == NULL || len < LPT_GP_STATE_SIZE) {
        return -1;
    }
    if (in[0] != LPT_GP_MAGIC0 || in[1] != LPT_GP_MAGIC1 ||
        in[2] != LPT_GP_MAGIC2 || in[3] != LPT_GP_MAGIC3) {
        return -2;
    }

    ensure_init();

    g_lpt.data_out = in[4];
    g_lpt.data_in = in[5];
    g_lpt.status = in[6];
    g_lpt.control = (BYTE)(in[7] & LPT_CTL_MASK);
    g_lpt.irq_pending = (in[8] != 0u) ? 1u : 0u;
    g_lpt.ack_pulse_pending = (in[9] != 0u) ? 1u : 0u;
    g_lpt.strobe_count = get_u32_le(in + 12);
    g_lpt.init_count = get_u32_le(in + 16);

    for (i = 0u; i < GP_NUM_AXES; i++) {
        g_gp.axes[i] = in[28u + i];
        g_gp.decay_us[i] = calc_decay_us(g_gp.axes[i]);
    }
    g_gp.buttons_pressed = (BYTE)(in[32] & 0x0Fu);
    g_gp.connected = (in[33] != 0u) ? 1u : 0u;
    g_gp.triggered = (in[34] != 0u) ? 1u : 0u;
    g_gp.trigger_us_lo = get_u32_le(in + 36);
    g_gp.trigger_us_hi = get_u32_le(in + 40);
    g_gp.now_us_lo = get_u32_le(in + 44);
    g_gp.now_us_hi = get_u32_le(in + 48);

    g_spk.port61 = (BYTE)(in[52] & SPK_P61_RW_MASK);
    g_spk.refresh_toggle = (in[53] != 0u) ? SPK_P61_REFRESH : 0u;
    g_spk.pit2_out = (in[54] != 0u) ? 1u : 0u;
    g_spk.pit2_mode = (BYTE)(in[55] & 0x07u);
    g_spk.pit2_latch_hi = (in[56] != 0u) ? 1u : 0u;
    g_spk.pit2_lsb_buf = in[57];
    g_spk.pit2_divisor = get_u16_le(in + 58);
    g_spk.pit2_counter = get_u32_le(in + 60);
    g_spk.phase_acc = get_u32_le(in + 64);

    return 0;
}

/* ---- Static PCM scratch buffer for JS interop ---- */

#define SPK_PCM_BUF_SAMPLES     1024u
static INT16 g_pcm_s16[SPK_PCM_BUF_SAMPLES];

WASM_EXPORT INT16 *lpt_gp_pcm_buf_ptr(void) {
    return g_pcm_s16;
}

WASM_EXPORT DWORD lpt_gp_pcm_buf_cap(void) {
    return SPK_PCM_BUF_SAMPLES;
}

WASM_EXPORT BYTE *lpt_gp_fifo_buf_ptr(void) {
    return g_lpt.fifo;
}

WASM_EXPORT DWORD lpt_gp_fifo_buf_cap(void) {
    return LPT_FIFO_CAP;
}
