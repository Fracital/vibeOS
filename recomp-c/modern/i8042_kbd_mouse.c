/*
 * Standalone freestanding wasm32 Intel 8042 / IBM PS/2 Keyboard and Auxiliary
 * Mouse Controller state machine (I/O ports 0x60 and 0x64).
 *
 * Specifications and origins:
 *   - IBM Personal Computer AT Technical Reference (1984), Keyboard / Auxiliary
 *     Controller (Intel 8042 / UPI-42):
 *       Port 0x60 (RW)  Output Buffer (R) / Input Buffer Data (W)
 *       Port 0x64 (R)   Status Register (OBF/IBF/SYS/A2/INH/AUXB/TO/PERR)
 *       Port 0x64 (W)   Controller Command Register
 *   - IBM Personal System/2 Hardware Interface Technical Reference (1988):
 *       8042 Controller RAM (bytes 0x00..0x1F, config byte at 0x00)
 *       Commands: 0x20..0x3F, 0x60..0x7F, 0xA7, 0xA8, 0xA9, 0xAA, 0xAB,
 *                 0xAD, 0xAE, 0xC0, 0xD0, 0xD1, 0xD2, 0xD3, 0xD4, 0xF0..0xFF
 *       Output Port A20 gate (bit 1) and active-low CPU reset (bit 0)
 *       PS/2 Keyboard command set (0xED, 0xEE, 0xF0, 0xF2, 0xF3, 0xF4, 0xF5,
 *                                  0xF6, 0xFE, 0xFF)
 *   - Microsoft IntelliMouse PS/2 Protocol Specification:
 *       Magic knock sample rate sequence (200, 100, 80 -> ID 0x03;
 *       200, 200, 80 from ID 0x03 -> ID 0x04 IntelliMouse Explorer)
 *       3-byte standard PS/2 and 4-byte IntelliMouse signed packet encoder.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

/* ---- Module constants ---- */

#define I8042_MODULE_VERSION    0x00008042u

/* I/O ports */
#define I8042_PORT_DATA         0x60u
#define I8042_PORT_STATUS_CMD   0x64u

/* Status register bits (port 0x64 read) */
#define I8042_ST_OBF            0x01u   /* Output Buffer Full (0x60 ready to read) */
#define I8042_ST_IBF            0x02u   /* Input Buffer Full */
#define I8042_ST_SYS            0x04u   /* System Flag (BAT passed) */
#define I8042_ST_A2             0x08u   /* 0 = data (0x60), 1 = command (0x64) */
#define I8042_ST_INH            0x10u   /* 1 = keyboard not inhibited */
#define I8042_ST_AUXB           0x20u   /* 1 = output byte is from aux/mouse */
#define I8042_ST_TO             0x40u   /* Timeout error */
#define I8042_ST_PERR           0x80u   /* Parity error */

/* Controller Configuration Byte bits (RAM[0x00]) */
#define I8042_CFG_KBD_INT       0x01u   /* Enable IRQ1 */
#define I8042_CFG_AUX_INT       0x02u   /* Enable IRQ12 */
#define I8042_CFG_SYS           0x04u   /* System flag */
#define I8042_CFG_KBD_DIS       0x10u   /* Disable keyboard clock */
#define I8042_CFG_AUX_DIS       0x20u   /* Disable auxiliary (mouse) clock */
#define I8042_CFG_XLAT          0x40u   /* Scan code Set 2 -> Set 1 translation */
#define I8042_CFG_MASK          0x77u   /* Writable bits (bits 3 and 7 reserved 0) */

/* Controller Output Port bits (commands 0xD0 / 0xD1) */
#define I8042_OUT_RESET_N       0x01u   /* Active-low CPU reset line (1 = normal) */
#define I8042_OUT_A20           0x02u   /* A20 address gate (1 = enabled) */
#define I8042_OUT_AUX_CLK       0x04u   /* Auxiliary clock */
#define I8042_OUT_AUX_DATA      0x08u   /* Auxiliary data */
#define I8042_OUT_IRQ1          0x10u   /* Keyboard OBF / IRQ1 mirror */
#define I8042_OUT_IRQ12         0x20u   /* Auxiliary OBF / IRQ12 mirror */
#define I8042_OUT_KBD_CLK       0x40u   /* Keyboard clock */
#define I8042_OUT_KBD_DATA      0x80u   /* Keyboard data */

/* Controller commands */
#define I8042_CMD_READ_RAM_BASE   0x20u
#define I8042_CMD_READ_RAM_END    0x3Fu
#define I8042_CMD_WRITE_RAM_BASE  0x60u
#define I8042_CMD_WRITE_RAM_END   0x7Fu
#define I8042_CMD_AUX_DISABLE     0xA7u
#define I8042_CMD_AUX_ENABLE      0xA8u
#define I8042_CMD_AUX_TEST        0xA9u
#define I8042_CMD_SELF_TEST       0xAAu
#define I8042_CMD_KBD_TEST        0xABu
#define I8042_CMD_KBD_DISABLE     0xADu
#define I8042_CMD_KBD_ENABLE      0xAEu
#define I8042_CMD_READ_INPUT      0xC0u
#define I8042_CMD_READ_OUTPUT     0xD0u
#define I8042_CMD_WRITE_OUTPUT    0xD1u
#define I8042_CMD_WRITE_KBD_OUT   0xD2u
#define I8042_CMD_WRITE_AUX_OUT   0xD3u
#define I8042_CMD_WRITE_AUX       0xD4u
#define I8042_CMD_PULSE_BASE      0xF0u
#define I8042_CMD_PULSE_RESET     0xFEu

/* Controller command responses */
#define I8042_RESP_SELF_TEST_OK   0x55u
#define I8042_RESP_PORT_TEST_OK   0x00u

/* PS/2 device protocol bytes */
#define PS2_ACK                   0xFAu
#define PS2_RESEND                0xFEu
#define PS2_BAT_OK                0xAAu
#define PS2_ERR                   0xFCu
#define PS2_ECHO                  0xEEu

/* PS/2 Keyboard commands */
#define KBD_CMD_SET_LEDS          0xEDu
#define KBD_CMD_ECHO              0xEEu
#define KBD_CMD_SCANCODE_SET      0xF0u
#define KBD_CMD_IDENTIFY          0xF2u
#define KBD_CMD_TYPEMATIC         0xF3u
#define KBD_CMD_ENABLE_SCAN       0xF4u
#define KBD_CMD_DISABLE_SCAN      0xF5u
#define KBD_CMD_SET_DEFAULTS      0xF6u
#define KBD_CMD_ALL_TYPEMATIC     0xF7u
#define KBD_CMD_ALL_MAKE_BREAK    0xF8u
#define KBD_CMD_ALL_MAKE          0xF9u
#define KBD_CMD_ALL_TM_MB         0xFAu
#define KBD_CMD_RESEND            0xFEu
#define KBD_CMD_RESET             0xFFu

/* PS/2 Mouse commands */
#define AUX_CMD_SCALE_1_1         0xE6u
#define AUX_CMD_SCALE_2_1         0xE7u
#define AUX_CMD_SET_RES           0xE8u
#define AUX_CMD_STATUS_REQ        0xE9u
#define AUX_CMD_STREAM_MODE       0xEAu
#define AUX_CMD_READ_DATA         0xEBu
#define AUX_CMD_RESET_WRAP        0xECu
#define AUX_CMD_SET_WRAP          0xEEu
#define AUX_CMD_REMOTE_MODE       0xF0u
#define AUX_CMD_GET_ID            0xF2u
#define AUX_CMD_SET_SAMPLE_RATE   0xF3u
#define AUX_CMD_ENABLE_REPORT     0xF4u
#define AUX_CMD_DISABLE_REPORT    0xF5u
#define AUX_CMD_SET_DEFAULTS      0xF6u
#define AUX_CMD_RESEND            0xFEu
#define AUX_CMD_RESET             0xFFu

/* PS/2 Mouse device IDs */
#define MOUSE_ID_STANDARD         0x00u
#define MOUSE_ID_INTELLIMOUSE     0x03u
#define MOUSE_ID_EXPLORER         0x04u

/* Mouse modes */
#define MOUSE_MODE_STREAM         0u
#define MOUSE_MODE_REMOTE         1u
#define MOUSE_MODE_WRAP           2u

/* Mouse button bits */
#define MOUSE_BTN_LEFT            0x01u
#define MOUSE_BTN_RIGHT           0x02u
#define MOUSE_BTN_MIDDLE          0x04u
#define MOUSE_BTN_X1              0x08u
#define MOUSE_BTN_X2              0x10u

/* Pending controller data byte target */
#define PENDING_NONE              0x00u
#define PENDING_WRITE_RAM         0x01u
#define PENDING_WRITE_OUTPUT      0x02u
#define PENDING_WRITE_KBD_OUT     0x03u
#define PENDING_WRITE_AUX_OUT     0x04u
#define PENDING_WRITE_AUX         0x05u

/* FIFO sizes (power of two) */
#define FIFO_CAP                  64u
#define FIFO_MASK                 (FIFO_CAP - 1u)
#define RAM_SIZE                  32u
#define SCRATCH_SIZE              256u

/* ---- Internal static state ---- */

typedef struct {
    BYTE buf[FIFO_CAP];
    DWORD head;
    DWORD tail;
    DWORD count;
} byte_fifo_t;

typedef struct {
    /* Controller registers */
    BYTE status;
    BYTE out_byte;
    BYTE ram[RAM_SIZE];
    BYTE output_port;
    BYTE input_port;
    BYTE pending_cmd;
    BYTE pending_ram_addr;
    BYTE last_cmd;
    BYTE last_data_sent;
    BYTE reset_requested;
    BYTE reset_count;

    /* Output latch & IRQ state */
    BYTE irq1_pending;
    BYTE irq12_pending;
    BYTE obf_source;    /* 0 = none, 1 = ctrl, 2 = kbd, 3 = aux */
    BYTE xlat_break;    /* Pending 0xF0 break prefix in Set 2->1 translation */

    /* Output FIFOs */
    byte_fifo_t ctrl_fifo;
    byte_fifo_t kbd_fifo;
    byte_fifo_t aux_fifo;

    /* Keyboard state */
    BYTE kbd_pending_cmd;
    BYTE kbd_enabled;
    BYTE kbd_leds;
    BYTE kbd_scancode_set;
    BYTE kbd_typematic;
    BYTE kbd_last_byte;

    /* Mouse / Auxiliary state */
    BYTE aux_pending_cmd;
    BYTE aux_device_id;
    BYTE aux_mode;
    BYTE aux_prev_mode;
    BYTE aux_reporting;
    BYTE aux_scaling_2_1;
    BYTE aux_resolution;
    BYTE aux_sample_rate;
    BYTE aux_buttons;
    BYTE aux_knock_state;
    BYTE aux_knock_hist[3];
    BYTE aux_knock_count;
    BYTE aux_last_byte;
    BYTE aux_last_pkt[4];
    BYTE aux_last_pkt_len;

    /* Telemetry counters */
    DWORD read_count_60;
    DWORD write_count_60;
    DWORD read_count_64;
    DWORD write_count_64;
    DWORD kbd_bytes_pushed;
    DWORD mouse_packets_pushed;
    DWORD a20_toggle_count;
} i8042_state_t;

static i8042_state_t g_st;
static BYTE g_scratch[SCRATCH_SIZE];

/* IBM PC/AT scan code Set 2 to Set 1 translation table (indices 0x00..0x83) */
static const BYTE g_set2_to_set1[132] = {
    0xFF, 0x43, 0x41, 0x3F, 0x3D, 0x3B, 0x3C, 0x58, /* 0x00..0x07 */
    0x64, 0x44, 0x42, 0x40, 0x3E, 0x0F, 0x29, 0x59, /* 0x08..0x0F */
    0x65, 0x38, 0x2A, 0x70, 0x1D, 0x10, 0x02, 0x5A, /* 0x10..0x17 */
    0x66, 0x71, 0x2C, 0x1F, 0x1E, 0x11, 0x03, 0x5B, /* 0x18..0x1F */
    0x67, 0x2E, 0x2D, 0x20, 0x12, 0x05, 0x04, 0x5C, /* 0x20..0x27 */
    0x68, 0x39, 0x2F, 0x21, 0x14, 0x13, 0x06, 0x5D, /* 0x28..0x2F */
    0x69, 0x31, 0x30, 0x23, 0x22, 0x15, 0x07, 0x5E, /* 0x30..0x37 */
    0x6A, 0x72, 0x32, 0x24, 0x16, 0x08, 0x09, 0x5F, /* 0x38..0x3F */
    0x6B, 0x33, 0x25, 0x17, 0x18, 0x0B, 0x0A, 0x60, /* 0x40..0x47 */
    0x6C, 0x34, 0x35, 0x26, 0x27, 0x19, 0x0C, 0x61, /* 0x48..0x4F */
    0x6D, 0x73, 0x28, 0x74, 0x1A, 0x0D, 0x62, 0x6E, /* 0x50..0x57 */
    0x3A, 0x36, 0x1C, 0x1B, 0x75, 0x2B, 0x63, 0x76, /* 0x58..0x5F */
    0x55, 0x56, 0x77, 0x78, 0x79, 0x7A, 0x0E, 0x7B, /* 0x60..0x67 */
    0x7C, 0x4F, 0x7D, 0x4B, 0x47, 0x7E, 0x7F, 0x6F, /* 0x68..0x6F */
    0x52, 0x53, 0x50, 0x4C, 0x4D, 0x48, 0x01, 0x45, /* 0x70..0x77 */
    0x57, 0x4E, 0x51, 0x4A, 0x37, 0x49, 0x46, 0x54, /* 0x78..0x7F */
    0x80, 0x81, 0x82, 0x41                          /* 0x80..0x83 */
};

/* ---- Internal helpers (no libc calls) ---- */

INTERNAL void zero_bytes(volatile BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void fifo_clear(byte_fifo_t *f) {
    f->head = 0u;
    f->tail = 0u;
    f->count = 0u;
}

INTERNAL void fifo_push(byte_fifo_t *f, BYTE val) {
    if (f->count >= FIFO_CAP) {
        /* Drop oldest byte on overflow to keep newest events */
        f->head = (f->head + 1u) & FIFO_MASK;
        f->count--;
    }
    f->buf[f->tail] = val;
    f->tail = (f->tail + 1u) & FIFO_MASK;
    f->count++;
}

INTERNAL DWORD fifo_pop(byte_fifo_t *f, BYTE *out) {
    if (f->count == 0u) {
        return 0u;
    }
    *out = f->buf[f->head];
    f->head = (f->head + 1u) & FIFO_MASK;
    f->count--;
    return 1u;
}

INTERNAL BYTE translate_kbd_byte(BYTE b) {
    if ((g_st.ram[0] & I8042_CFG_XLAT) == 0u) {
        return b;
    }
    if (b == 0xF0u) {
        g_st.xlat_break = 1u;
        return 0xF0u; /* Sentinel: caller suppresses emission */
    }
    if (b == 0xE0u || b == 0xE1u) {
        return b;
    }
    if (b < 132u) {
        BYTE t = g_set2_to_set1[b];
        if (g_st.xlat_break) {
            g_st.xlat_break = 0u;
            return (BYTE)(t | 0x80u);
        }
        return t;
    }
    g_st.xlat_break = 0u;
    return b;
}

INTERNAL void refresh_output_port_irq_bits(void) {
    BYTE p = g_st.output_port;
    p &= (BYTE)~(I8042_OUT_IRQ1 | I8042_OUT_IRQ12);
    if (g_st.irq1_pending) {
        p |= I8042_OUT_IRQ1;
    }
    if (g_st.irq12_pending) {
        p |= I8042_OUT_IRQ12;
    }
    g_st.output_port = p;
}

INTERNAL void refill_obf(void) {
    BYTE b = 0u;
    if ((g_st.status & I8042_ST_OBF) != 0u) {
        return;
    }
    if (fifo_pop(&g_st.ctrl_fifo, &b)) {
        g_st.out_byte = b;
        g_st.obf_source = 1u;
        g_st.status = (BYTE)((g_st.status | I8042_ST_OBF) & (BYTE)~I8042_ST_AUXB);
        g_st.irq1_pending = 0u;
        g_st.irq12_pending = 0u;
        refresh_output_port_irq_bits();
        return;
    }
    if (fifo_pop(&g_st.kbd_fifo, &b)) {
        g_st.out_byte = b;
        g_st.obf_source = 2u;
        g_st.status = (BYTE)((g_st.status | I8042_ST_OBF) & (BYTE)~I8042_ST_AUXB);
        g_st.irq1_pending = (BYTE)((g_st.ram[0] & I8042_CFG_KBD_INT) ? 1u : 0u);
        g_st.irq12_pending = 0u;
        refresh_output_port_irq_bits();
        return;
    }
    if (fifo_pop(&g_st.aux_fifo, &b)) {
        g_st.out_byte = b;
        g_st.obf_source = 3u;
        g_st.status = (BYTE)(g_st.status | I8042_ST_OBF | I8042_ST_AUXB);
        g_st.irq1_pending = 0u;
        g_st.irq12_pending = (BYTE)((g_st.ram[0] & I8042_CFG_AUX_INT) ? 1u : 0u);
        refresh_output_port_irq_bits();
        return;
    }
    g_st.obf_source = 0u;
    g_st.status &= (BYTE)~(I8042_ST_OBF | I8042_ST_AUXB);
    g_st.irq1_pending = 0u;
    g_st.irq12_pending = 0u;
    refresh_output_port_irq_bits();
}

INTERNAL void queue_ctrl(BYTE b) {
    fifo_push(&g_st.ctrl_fifo, b);
    refill_obf();
}

INTERNAL void queue_kbd(BYTE b) {
    g_st.kbd_last_byte = b;
    fifo_push(&g_st.kbd_fifo, b);
    g_st.kbd_bytes_pushed++;
    refill_obf();
}

INTERNAL void queue_aux(BYTE b) {
    g_st.aux_last_byte = b;
    fifo_push(&g_st.aux_fifo, b);
    refill_obf();
}

INTERNAL void kbd_set_defaults(void) {
    g_st.kbd_enabled = 1u;
    g_st.kbd_scancode_set = 2u;
    g_st.kbd_typematic = 0x2Bu; /* 10.9 cps, 500 ms delay */
    g_st.kbd_pending_cmd = 0u;
    g_st.xlat_break = 0u;
}

INTERNAL void mouse_set_defaults(void) {
    g_st.aux_device_id = MOUSE_ID_STANDARD;
    g_st.aux_mode = MOUSE_MODE_STREAM;
    g_st.aux_prev_mode = MOUSE_MODE_STREAM;
    g_st.aux_reporting = 0u;
    g_st.aux_scaling_2_1 = 0u;
    g_st.aux_resolution = 2u;   /* 4 counts/mm */
    g_st.aux_sample_rate = 100u;
    g_st.aux_pending_cmd = 0u;
    g_st.aux_knock_count = 0u;
    g_st.aux_knock_hist[0] = 0u;
    g_st.aux_knock_hist[1] = 0u;
    g_st.aux_knock_hist[2] = 0u;
}

INTERNAL DWORD encode_mouse_packet_internal(
    INT32 dx,
    INT32 dy,
    INT32 dz,
    BYTE buttons,
    BYTE device_id,
    BYTE *out
) {
    BYTE x_ovf = 0u;
    BYTE y_ovf = 0u;
    BYTE x_sign = 0u;
    BYTE y_sign = 0u;
    BYTE b0;

    if (dx > 255) {
        dx = 255;
        x_ovf = 1u;
    } else if (dx < -256) {
        dx = -256;
        x_ovf = 1u;
    }
    if (dy > 255) {
        dy = 255;
        y_ovf = 1u;
    } else if (dy < -256) {
        dy = -256;
        y_ovf = 1u;
    }

    if (dx < 0) {
        x_sign = 1u;
    }
    if (dy < 0) {
        y_sign = 1u;
    }

    /* Bit 3 of byte 0 is always 1 per PS/2 mouse specification */
    b0 = (BYTE)(
        0x08u |
        (buttons & 0x07u) |
        (x_sign << 4) |
        (y_sign << 5) |
        (x_ovf << 6) |
        (y_ovf << 7)
    );

    out[0] = b0;
    out[1] = (BYTE)((DWORD)dx & 0xFFu);
    out[2] = (BYTE)((DWORD)dy & 0xFFu);

    if (device_id == MOUSE_ID_INTELLIMOUSE) {
        if (dz > 127) {
            dz = 127;
        } else if (dz < -128) {
            dz = -128;
        }
        out[3] = (BYTE)((DWORD)dz & 0xFFu);
        return 4u;
    }

    if (device_id == MOUSE_ID_EXPLORER) {
        BYTE b3;
        if (dz > 7) {
            dz = 7;
        } else if (dz < -8) {
            dz = -8;
        }
        b3 = (BYTE)(((DWORD)dz & 0x0Fu) |
                    ((buttons & MOUSE_BTN_X1) ? 0x10u : 0u) |
                    ((buttons & MOUSE_BTN_X2) ? 0x20u : 0u));
        out[3] = b3;
        return 4u;
    }

    return 3u;
}

INTERNAL void mouse_knock_step(BYTE rate) {
    g_st.aux_knock_hist[0] = g_st.aux_knock_hist[1];
    g_st.aux_knock_hist[1] = g_st.aux_knock_hist[2];
    g_st.aux_knock_hist[2] = rate;
    if (g_st.aux_knock_count < 3u) {
        g_st.aux_knock_count++;
    }
    if (g_st.aux_knock_count == 3u) {
        if (g_st.aux_knock_hist[0] == 200u &&
            g_st.aux_knock_hist[1] == 100u &&
            g_st.aux_knock_hist[2] == 80u) {
            g_st.aux_device_id = MOUSE_ID_INTELLIMOUSE;
            g_st.aux_knock_count = 0u;
        } else if (g_st.aux_device_id == MOUSE_ID_INTELLIMOUSE &&
                   g_st.aux_knock_hist[0] == 200u &&
                   g_st.aux_knock_hist[1] == 200u &&
                   g_st.aux_knock_hist[2] == 80u) {
            g_st.aux_device_id = MOUSE_ID_EXPLORER;
            g_st.aux_knock_count = 0u;
        }
    }
}

INTERNAL void set_output_port(BYTE val) {
    BYTE old_a20 = (BYTE)((g_st.output_port & I8042_OUT_A20) ? 1u : 0u);
    BYTE new_a20 = (BYTE)((val & I8042_OUT_A20) ? 1u : 0u);
    if (old_a20 != new_a20) {
        g_st.a20_toggle_count++;
    }
    g_st.output_port = val;
    if ((val & I8042_OUT_RESET_N) == 0u) {
        g_st.reset_requested = 1u;
        g_st.reset_count++;
    }
    refresh_output_port_irq_bits();
}

INTERNAL void sync_sys_flag_from_cfg(void) {
    if (g_st.ram[0] & I8042_CFG_SYS) {
        g_st.status |= I8042_ST_SYS;
    } else {
        g_st.status &= (BYTE)~I8042_ST_SYS;
    }
}

INTERNAL void handle_kbd_data(BYTE val) {
    if (g_st.kbd_pending_cmd != 0u) {
        BYTE cmd = g_st.kbd_pending_cmd;
        g_st.kbd_pending_cmd = 0u;
        switch (cmd) {
        case KBD_CMD_SET_LEDS:
            g_st.kbd_leds = (BYTE)(val & 0x07u);
            queue_kbd(PS2_ACK);
            return;
        case KBD_CMD_SCANCODE_SET:
            if (val == 0u) {
                queue_kbd(PS2_ACK);
                queue_kbd(g_st.kbd_scancode_set);
            } else if (val >= 1u && val <= 3u) {
                g_st.kbd_scancode_set = val;
                queue_kbd(PS2_ACK);
            } else {
                queue_kbd(PS2_RESEND);
            }
            return;
        case KBD_CMD_TYPEMATIC:
            g_st.kbd_typematic = (BYTE)(val & 0x7Fu);
            queue_kbd(PS2_ACK);
            return;
        default:
            break;
        }
    }

    switch (val) {
    case KBD_CMD_SET_LEDS:
        g_st.kbd_pending_cmd = KBD_CMD_SET_LEDS;
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_ECHO:
        queue_kbd(PS2_ECHO);
        break;
    case KBD_CMD_SCANCODE_SET:
        g_st.kbd_pending_cmd = KBD_CMD_SCANCODE_SET;
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_IDENTIFY:
        queue_kbd(PS2_ACK);
        queue_kbd(0xABu);
        queue_kbd(0x83u);
        break;
    case KBD_CMD_TYPEMATIC:
        g_st.kbd_pending_cmd = KBD_CMD_TYPEMATIC;
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_ENABLE_SCAN:
        g_st.kbd_enabled = 1u;
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_DISABLE_SCAN:
        g_st.kbd_enabled = 0u;
        kbd_set_defaults();
        g_st.kbd_enabled = 0u;
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_SET_DEFAULTS:
        kbd_set_defaults();
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_ALL_TYPEMATIC:
    case KBD_CMD_ALL_MAKE_BREAK:
    case KBD_CMD_ALL_MAKE:
    case KBD_CMD_ALL_TM_MB:
        queue_kbd(PS2_ACK);
        break;
    case KBD_CMD_RESEND:
        queue_kbd(g_st.kbd_last_byte);
        break;
    case KBD_CMD_RESET:
        kbd_set_defaults();
        fifo_clear(&g_st.kbd_fifo);
        queue_kbd(PS2_ACK);
        queue_kbd(PS2_BAT_OK);
        break;
    default:
        queue_kbd(PS2_ACK);
        break;
    }
}

INTERNAL void handle_aux_data(BYTE val) {
    /* In wrap mode, echo every byte except Reset (0xFF) and Reset Wrap (0xEC) */
    if (g_st.aux_mode == MOUSE_MODE_WRAP &&
        val != AUX_CMD_RESET && val != AUX_CMD_RESET_WRAP) {
        queue_aux(val);
        return;
    }

    if (g_st.aux_pending_cmd != 0u) {
        BYTE cmd = g_st.aux_pending_cmd;
        g_st.aux_pending_cmd = 0u;
        switch (cmd) {
        case AUX_CMD_SET_RES:
            g_st.aux_resolution = (BYTE)(val & 0x03u);
            queue_aux(PS2_ACK);
            return;
        case AUX_CMD_SET_SAMPLE_RATE:
            g_st.aux_sample_rate = val;
            mouse_knock_step(val);
            queue_aux(PS2_ACK);
            return;
        default:
            break;
        }
    }

    switch (val) {
    case AUX_CMD_SCALE_1_1:
        g_st.aux_scaling_2_1 = 0u;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_SCALE_2_1:
        g_st.aux_scaling_2_1 = 1u;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_SET_RES:
        g_st.aux_pending_cmd = AUX_CMD_SET_RES;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_STATUS_REQ: {
        BYTE s0 = (BYTE)(
            (g_st.aux_buttons & 0x07u) |
            (g_st.aux_scaling_2_1 ? 0x10u : 0u) |
            (g_st.aux_reporting ? 0x20u : 0u) |
            ((g_st.aux_mode == MOUSE_MODE_REMOTE) ? 0x40u : 0u)
        );
        queue_aux(PS2_ACK);
        queue_aux(s0);
        queue_aux(g_st.aux_resolution);
        queue_aux(g_st.aux_sample_rate);
        break;
    }
    case AUX_CMD_STREAM_MODE:
        g_st.aux_mode = MOUSE_MODE_STREAM;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_READ_DATA: {
        BYTE pkt[4];
        DWORD n = encode_mouse_packet_internal(
            0, 0, 0, g_st.aux_buttons, g_st.aux_device_id, pkt
        );
        DWORD i;
        queue_aux(PS2_ACK);
        for (i = 0u; i < n; i++) {
            queue_aux(pkt[i]);
        }
        break;
    }
    case AUX_CMD_RESET_WRAP:
        g_st.aux_mode = g_st.aux_prev_mode;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_SET_WRAP:
        if (g_st.aux_mode != MOUSE_MODE_WRAP) {
            g_st.aux_prev_mode = g_st.aux_mode;
        }
        g_st.aux_mode = MOUSE_MODE_WRAP;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_REMOTE_MODE:
        g_st.aux_mode = MOUSE_MODE_REMOTE;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_GET_ID:
        queue_aux(PS2_ACK);
        queue_aux(g_st.aux_device_id);
        break;
    case AUX_CMD_SET_SAMPLE_RATE:
        g_st.aux_pending_cmd = AUX_CMD_SET_SAMPLE_RATE;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_ENABLE_REPORT:
        g_st.aux_reporting = 1u;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_DISABLE_REPORT:
        g_st.aux_reporting = 0u;
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_SET_DEFAULTS:
        mouse_set_defaults();
        queue_aux(PS2_ACK);
        break;
    case AUX_CMD_RESEND:
        queue_aux(g_st.aux_last_byte);
        break;
    case AUX_CMD_RESET:
        mouse_set_defaults();
        fifo_clear(&g_st.aux_fifo);
        queue_aux(PS2_ACK);
        queue_aux(PS2_BAT_OK);
        queue_aux(MOUSE_ID_STANDARD);
        break;
    default:
        queue_aux(PS2_ACK);
        break;
    }
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD i8042_get_version(void) {
    return I8042_MODULE_VERSION;
}

WASM_EXPORT BYTE *i8042_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD i8042_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT void i8042_reset(void) {
    zero_bytes((volatile BYTE *)&g_st, (DWORD)sizeof(g_st));
    g_st.ram[0] = (BYTE)(I8042_CFG_KBD_INT | I8042_CFG_AUX_INT |
                         I8042_CFG_SYS | I8042_CFG_XLAT);
    g_st.status = (BYTE)(I8042_ST_SYS | I8042_ST_INH);
    g_st.output_port = (BYTE)(I8042_OUT_RESET_N | I8042_OUT_A20 |
                              I8042_OUT_KBD_CLK | I8042_OUT_KBD_DATA |
                              I8042_OUT_AUX_CLK | I8042_OUT_AUX_DATA);
    g_st.input_port = 0x80u; /* Keyboard unlocked */
    kbd_set_defaults();
    mouse_set_defaults();
}

WASM_EXPORT BYTE i8042_read_port(WORD port) {
    if (port == I8042_PORT_STATUS_CMD) {
        g_st.read_count_64++;
        refill_obf();
        return g_st.status;
    }
    if (port == I8042_PORT_DATA) {
        BYTE val;
        g_st.read_count_60++;
        refill_obf();
        if ((g_st.status & I8042_ST_OBF) == 0u) {
            return g_st.out_byte;
        }
        val = g_st.out_byte;
        g_st.status &= (BYTE)~(I8042_ST_OBF | I8042_ST_AUXB);
        g_st.obf_source = 0u;
        g_st.irq1_pending = 0u;
        g_st.irq12_pending = 0u;
        refill_obf();
        return val;
    }
    return 0xFFu;
}

WASM_EXPORT void i8042_write_cmd(BYTE cmd) {
    g_st.write_count_64++;
    g_st.last_cmd = cmd;
    g_st.status |= I8042_ST_A2;
    g_st.pending_cmd = PENDING_NONE;

    /* Read controller RAM (0x20..0x3F; 0x20 = config byte) */
    if (cmd >= I8042_CMD_READ_RAM_BASE && cmd <= I8042_CMD_READ_RAM_END) {
        BYTE idx = (BYTE)(cmd & 0x1Fu);
        queue_ctrl(g_st.ram[idx]);
        return;
    }

    /* Write controller RAM (0x60..0x7F; 0x60 = config byte) */
    if (cmd >= I8042_CMD_WRITE_RAM_BASE && cmd <= I8042_CMD_WRITE_RAM_END) {
        g_st.pending_cmd = PENDING_WRITE_RAM;
        g_st.pending_ram_addr = (BYTE)(cmd & 0x1Fu);
        return;
    }

    /* Pulse output port lines (0xF0..0xFF; 0xFE pulses reset bit 0) */
    if (cmd >= I8042_CMD_PULSE_BASE) {
        if ((cmd & 0x01u) == 0u) {
            g_st.reset_requested = 1u;
            g_st.reset_count++;
        }
        return;
    }

    switch (cmd) {
    case I8042_CMD_AUX_DISABLE:
        g_st.ram[0] |= I8042_CFG_AUX_DIS;
        break;
    case I8042_CMD_AUX_ENABLE:
        g_st.ram[0] &= (BYTE)~I8042_CFG_AUX_DIS;
        break;
    case I8042_CMD_AUX_TEST:
        queue_ctrl(I8042_RESP_PORT_TEST_OK);
        break;
    case I8042_CMD_SELF_TEST:
        g_st.ram[0] |= I8042_CFG_SYS;
        g_st.status |= I8042_ST_SYS;
        queue_ctrl(I8042_RESP_SELF_TEST_OK);
        break;
    case I8042_CMD_KBD_TEST:
        queue_ctrl(I8042_RESP_PORT_TEST_OK);
        break;
    case I8042_CMD_KBD_DISABLE:
        g_st.ram[0] |= I8042_CFG_KBD_DIS;
        break;
    case I8042_CMD_KBD_ENABLE:
        g_st.ram[0] &= (BYTE)~I8042_CFG_KBD_DIS;
        break;
    case I8042_CMD_READ_INPUT:
        queue_ctrl(g_st.input_port);
        break;
    case I8042_CMD_READ_OUTPUT:
        refresh_output_port_irq_bits();
        queue_ctrl(g_st.output_port);
        break;
    case I8042_CMD_WRITE_OUTPUT:
        g_st.pending_cmd = PENDING_WRITE_OUTPUT;
        break;
    case I8042_CMD_WRITE_KBD_OUT:
        g_st.pending_cmd = PENDING_WRITE_KBD_OUT;
        break;
    case I8042_CMD_WRITE_AUX_OUT:
        g_st.pending_cmd = PENDING_WRITE_AUX_OUT;
        break;
    case I8042_CMD_WRITE_AUX:
        g_st.pending_cmd = PENDING_WRITE_AUX;
        break;
    default:
        break;
    }
}

WASM_EXPORT void i8042_write_data(BYTE val) {
    BYTE pending = g_st.pending_cmd;
    g_st.write_count_60++;
    g_st.last_data_sent = val;
    g_st.status &= (BYTE)~I8042_ST_A2;
    g_st.pending_cmd = PENDING_NONE;

    if (pending == PENDING_WRITE_RAM) {
        BYTE idx = (BYTE)(g_st.pending_ram_addr & 0x1Fu);
        if (idx == 0u) {
            g_st.ram[0] = (BYTE)(val & I8042_CFG_MASK);
            sync_sys_flag_from_cfg();
            /* Re-evaluate IRQ flags if an output byte is already latched */
            if (g_st.obf_source == 2u) {
                g_st.irq1_pending = (BYTE)((g_st.ram[0] & I8042_CFG_KBD_INT) ? 1u : 0u);
            } else if (g_st.obf_source == 3u) {
                g_st.irq12_pending = (BYTE)((g_st.ram[0] & I8042_CFG_AUX_INT) ? 1u : 0u);
            }
            refresh_output_port_irq_bits();
        } else {
            g_st.ram[idx] = val;
        }
        return;
    }

    if (pending == PENDING_WRITE_OUTPUT) {
        set_output_port(val);
        return;
    }

    if (pending == PENDING_WRITE_KBD_OUT) {
        queue_kbd(val);
        return;
    }

    if (pending == PENDING_WRITE_AUX_OUT) {
        queue_aux(val);
        return;
    }

    if (pending == PENDING_WRITE_AUX) {
        handle_aux_data(val);
        return;
    }

    handle_kbd_data(val);
}

WASM_EXPORT void i8042_write_port(WORD port, BYTE val) {
    if (port == I8042_PORT_STATUS_CMD) {
        i8042_write_cmd(val);
    } else if (port == I8042_PORT_DATA) {
        i8042_write_data(val);
    }
}

WASM_EXPORT void i8042_push_scancode(BYTE scancode) {
    if (!g_st.kbd_enabled || (g_st.ram[0] & I8042_CFG_KBD_DIS) != 0u) {
        return;
    }
    if ((g_st.ram[0] & I8042_CFG_XLAT) != 0u) {
        BYTE t = translate_kbd_byte(scancode);
        if (scancode == 0xF0u && t == 0xF0u) {
            return;
        }
        queue_kbd(t);
    } else {
        queue_kbd(scancode);
    }
}

WASM_EXPORT DWORD i8042_encode_mouse_packet(
    INT32 dx,
    INT32 dy,
    INT32 dz,
    BYTE buttons,
    BYTE device_id,
    BYTE *out_ptr
) {
    if (out_ptr == 0) {
        return 0u;
    }
    return encode_mouse_packet_internal(dx, dy, dz, buttons, device_id, out_ptr);
}

WASM_EXPORT DWORD i8042_mouse_event(INT32 dx, INT32 dy, INT32 dz, BYTE buttons) {
    DWORD n;
    DWORD i;
    g_st.aux_buttons = (BYTE)(buttons & 0x1Fu);
    if ((g_st.ram[0] & I8042_CFG_AUX_DIS) != 0u) {
        return 0u;
    }
    if (g_st.aux_mode != MOUSE_MODE_STREAM || !g_st.aux_reporting) {
        return 0u;
    }
    n = encode_mouse_packet_internal(
        dx, dy, dz, g_st.aux_buttons, g_st.aux_device_id, g_st.aux_last_pkt
    );
    g_st.aux_last_pkt_len = (BYTE)n;
    for (i = 0u; i < n; i++) {
        queue_aux(g_st.aux_last_pkt[i]);
    }
    g_st.mouse_packets_pushed++;
    return n;
}

/* ---- State accessors ---- */

WASM_EXPORT BYTE i8042_get_status(void) {
    refill_obf();
    return g_st.status;
}

WASM_EXPORT BYTE i8042_get_config(void) {
    return g_st.ram[0];
}

WASM_EXPORT BYTE i8042_get_output_port(void) {
    refresh_output_port_irq_bits();
    return g_st.output_port;
}

WASM_EXPORT BYTE i8042_get_a20(void) {
    return (BYTE)((g_st.output_port & I8042_OUT_A20) ? 1u : 0u);
}

WASM_EXPORT void i8042_set_a20(BYTE enabled) {
    BYTE p = g_st.output_port;
    if (enabled) {
        p |= I8042_OUT_A20;
    } else {
        p &= (BYTE)~I8042_OUT_A20;
    }
    set_output_port(p);
}

WASM_EXPORT BYTE i8042_get_irq1(void) {
    return g_st.irq1_pending;
}

WASM_EXPORT BYTE i8042_get_irq12(void) {
    return g_st.irq12_pending;
}

WASM_EXPORT BYTE i8042_get_reset_requested(void) {
    return g_st.reset_requested;
}

WASM_EXPORT void i8042_clear_reset_requested(void) {
    g_st.reset_requested = 0u;
}

WASM_EXPORT BYTE i8042_get_kbd_leds(void) {
    return g_st.kbd_leds;
}

WASM_EXPORT BYTE i8042_get_kbd_scancode_set(void) {
    return g_st.kbd_scancode_set;
}

WASM_EXPORT BYTE i8042_get_kbd_enabled(void) {
    return g_st.kbd_enabled;
}

WASM_EXPORT BYTE i8042_get_mouse_id(void) {
    return g_st.aux_device_id;
}

WASM_EXPORT BYTE i8042_get_mouse_sample_rate(void) {
    return g_st.aux_sample_rate;
}

WASM_EXPORT BYTE i8042_get_mouse_reporting(void) {
    return g_st.aux_reporting;
}

WASM_EXPORT BYTE i8042_get_mouse_resolution(void) {
    return g_st.aux_resolution;
}

WASM_EXPORT BYTE i8042_get_mouse_mode(void) {
    return g_st.aux_mode;
}

WASM_EXPORT DWORD i8042_get_kbd_queue_len(void) {
    return g_st.kbd_fifo.count;
}

WASM_EXPORT DWORD i8042_get_aux_queue_len(void) {
    return g_st.aux_fifo.count;
}

WASM_EXPORT DWORD i8042_get_ctrl_queue_len(void) {
    return g_st.ctrl_fifo.count;
}

WASM_EXPORT DWORD i8042_self_test(void) {
    BYTE pkt[4];
    DWORD n;
    DWORD pass = 1u;

    /* Verify standard 3-byte PS/2 packet encoding */
    n = encode_mouse_packet_internal(-5, 12, 3, MOUSE_BTN_LEFT | MOUSE_BTN_RIGHT, MOUSE_ID_STANDARD, pkt);
    if (n != 3u || pkt[0] != (BYTE)(0x08u | 0x03u | 0x10u) || pkt[1] != 0xFBu || pkt[2] != 0x0Cu) {
        pass = 0u;
    }

    /* Verify 4-byte IntelliMouse packet encoding */
    n = encode_mouse_packet_internal(300, -300, -2, MOUSE_BTN_MIDDLE, MOUSE_ID_INTELLIMOUSE, pkt);
    if (n != 4u || (pkt[0] & 0xC0u) != 0xC0u || (pkt[0] & 0x24u) != 0x24u || pkt[3] != 0xFEu) {
        pass = 0u;
    }

    /* Verify Set 2 -> Set 1 translation of 'A' (0x1C -> 0x1E) */
    if (g_set2_to_set1[0x1C] != 0x1Eu) {
        pass = 0u;
    }

    return pass;
}
