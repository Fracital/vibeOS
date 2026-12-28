/*
 * NT 5.1 (Windows XP SP1) SoftPC Video Subsystem core helpers:
 *   - CGA/MDA/EGA/VGA video mode table (modes 0x00..0x07, 0x0D..0x13)
 *   - CGA 6845 CRTC mode control (0x3D8), color select (0x3D9),
 *     status register (0x3DA) 4-state waveform, and cursor encode/decode
 *   - INT 10h text-mode BDA cell math and scroll rectangle clamping
 *   - EGA/VGA 64-color (2-bit rgbRGB) <-> 8-bit RGB palette conversion,
 *     VGA greyify luminance formula, and attribute-controller 16-entry map
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/softpc.new/:
 *   - base/video/video.c:
 *       vd_mode_table[] (lines 344-366)
 *       vd_page_offset / vd_regen_offset / vd_high_offset / vd_medium_offset
 *       (lines 398-405)
 *       VD_ROWS_ON_SCREEN default 24 (0-based, i.e. 25 rows, line 768)
 *       vd_crt_palette default 0x30 (0x3F for mode 6, lines 808-813)
 *   - base/inc/video.h:
 *       R10_CURS_START=10, R11_CURS_END=11, CGA_R12_START_ADDRH=12,
 *       CGA_R13_START_ADDRL=13, R14_CURS_ADDRH=14, R15_CURS_ADDRL=15
 *       VD_CLEAR_TEXT=((7 << 8) | ' '), VD_CLEAR_GRAPHICS=0, ONELINEOFF=320
 *   - base/video/cga.c:
 *       CURSOR_NON_DISPLAY_BIT=(1 << 5), CURSOR_USED_BITS=0x1f (lines 110-112)
 *       0x3DA status state machine s_lengths={8, 18, 8, 6}, values 0xF0/0xF1/0xF9
 *       (lines 240-342)
 *       ALPHA_80x25=0x01, GRAPH=0x02, BW_ENABLE=0x04, VIDEO_ENABLE=0x08,
 *       GRAPH_640x200=0x10, COLOR_MASK=0x3F (lines 402-409, 730-865)
 *       cga_text_palette[] (lines 893-911)
 *       R14/R15 cursor offset math (lines 685-715)
 *   - base/video/ega_vide.c:
 *       ega_set_palette() INT 10h AH=10h AL=0..3, EGA_AC_INDEX_DATA,
 *       overscan register 17, AR10 bit 3 blink/intensity (lines 1811-1895)
 *   - base/video/vga_vide.c:
 *       greyify() = (30*r + 59*g + 11*b) / 100 (lines 99-107)
 *       vga_set_palette() AL=0x07..0x1B, AR10 bit 7 paging mode,
 *       AR14 (pixel padding) register 20 (lines 448-595)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from base/inc/video.h and base/video/cga.c ---- */

#define VD_BAD_MODE             0xFFu
#define VD_CLEAR_TEXT           ((7u << 8) | (uint32_t)' ')
#define VD_CLEAR_GRAPHICS       0u
#define ONELINEOFF              320u
#define CGA_REGEN_WORDS         8192u   /* CGA_REGEN_LENGTH / 2 = 16384 / 2 */

#define CURSOR_NON_DISPLAY_BIT  0x20u
#define CURSOR_USED_BITS        0x1Fu

#define CGA_RESET               0x00u
#define CGA_ALPHA_80x25         0x01u
#define CGA_GRAPH               0x02u
#define CGA_BW_ENABLE           0x04u
#define CGA_VIDEO_ENABLE        0x08u
#define CGA_GRAPH_640x200       0x10u
#define CGA_BLINK_ENABLE        0x20u
#define CGA_COLOR_MASK          0x3Fu

#define CGA_STAT_DE_MASK        0x01u
#define CGA_STAT_VSYNC_MASK     0x08u

#define SPVIDEO_MODE_COUNT      0x14u
#define SPVIDEO_IO_BUF_SIZE     64u

/* ---- Static I/O scratch buffer ---- */

static uint8_t g_io_buf[SPVIDEO_IO_BUF_SIZE];

WASM_EXPORT uint32_t spvideo_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t spvideo_get_io_buf_size(void) {
    return SPVIDEO_IO_BUF_SIZE;
}

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

/* ---- Video mode table (base/video/video.c vd_mode_table[]) ---- */

typedef struct {
    uint32_t start_addr;
    uint32_t end_addr;
    uint16_t clear_char;
    uint16_t colors;
    uint16_t page_size;
    uint16_t width_px;
    uint16_t height_px;
    uint8_t  mode_control;
    uint8_t  cols;
    uint8_t  rows;
    uint8_t  char_height;
    uint8_t  bpp;
    uint8_t  is_graphics;
    uint8_t  npages;
    uint8_t  valid;
} SPVIDEO_MODE_INFO;

static const SPVIDEO_MODE_INFO g_mode_table[SPVIDEO_MODE_COUNT] = {
    /* 0x00: 40x25 B/W text (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_TEXT,     16u,  2048u, 320u, 200u, 0x2Cu, 40u, 25u,  8u, 4u, 0u, 8u, 1u },
    /* 0x01: 40x25 color text (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_TEXT,     16u,  2048u, 320u, 200u, 0x28u, 40u, 25u,  8u, 4u, 0u, 8u, 1u },
    /* 0x02: 80x25 B/W text (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_TEXT,     16u,  4096u, 640u, 200u, 0x2Du, 80u, 25u,  8u, 4u, 0u, 8u, 1u },
    /* 0x03: 80x25 color text (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_TEXT,     16u,  4096u, 640u, 200u, 0x29u, 80u, 25u,  8u, 4u, 0u, 8u, 1u },
    /* 0x04: 320x200 4-color graphics (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_GRAPHICS,  4u, 16384u, 320u, 200u, 0x2Au, 40u, 25u,  8u, 2u, 1u, 1u, 1u },
    /* 0x05: 320x200 4-color B/W graphics (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_GRAPHICS,  4u, 16384u, 320u, 200u, 0x2Eu, 40u, 25u,  8u, 2u, 1u, 1u, 1u },
    /* 0x06: 640x200 2-color graphics (CGA) */
    { 0xB8000u, 0xBFFFFu, VD_CLEAR_GRAPHICS,  2u, 16384u, 640u, 200u, 0x1Eu, 80u, 25u,  8u, 1u, 1u, 1u, 1u },
    /* 0x07: 80x25 mono text (MDA, ncols=0 in vd_mode_table) */
    { 0xB0000u, 0xB7FFFu, VD_CLEAR_TEXT,      0u,  4096u, 720u, 350u, 0x29u, 80u, 25u, 14u, 1u, 0u, 8u, 1u },
    /* 0x08..0x0C: invalid or font-load modes */
    { 0u,       0u,       0u,                 0u,     0u,   0u,   0u, VD_BAD_MODE, 0u, 0u, 0u, 0u, 0u, 0u, 0u },
    { 0u,       0u,       0u,                 0u,     0u,   0u,   0u, VD_BAD_MODE, 0u, 0u, 0u, 0u, 0u, 0u, 0u },
    { 0u,       0u,       0u,                 0u,     0u,   0u,   0u, VD_BAD_MODE, 0u, 0u, 0u, 0u, 0u, 0u, 0u },
    { 0xA0000u, 0xAFFFFu, 0u,                 0u,     0u,   0u,   0u, VD_BAD_MODE, 0u, 0u, 0u, 0u, 0u, 0u, 0u },
    { 0xA0000u, 0xAFFFFu, 0u,                 0u,     0u,   0u,   0u, VD_BAD_MODE, 0u, 0u, 0u, 0u, 0u, 0u, 0u },
    /* 0x0D: 320x200 16-color graphics (EGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS, 16u,  8192u, 320u, 200u, VD_BAD_MODE, 40u, 25u,  8u, 4u, 1u, 8u, 1u },
    /* 0x0E: 640x200 16-color graphics (EGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS, 16u, 16384u, 640u, 200u, VD_BAD_MODE, 80u, 25u,  8u, 4u, 1u, 4u, 1u },
    /* 0x0F: 640x350 mono graphics (EGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS,  2u, 32768u, 640u, 350u, VD_BAD_MODE, 80u, 25u, 14u, 1u, 1u, 2u, 1u },
    /* 0x10: 640x350 16-color graphics (EGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS, 16u, 32768u, 640u, 350u, VD_BAD_MODE, 80u, 25u, 14u, 4u, 1u, 2u, 1u },
    /* 0x11: 640x480 2-color graphics (VGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS,  2u, 38400u, 640u, 480u, VD_BAD_MODE, 80u, 30u, 16u, 1u, 1u, 1u, 1u },
    /* 0x12: 640x480 16-color graphics (VGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS, 16u, 38400u, 640u, 480u, VD_BAD_MODE, 80u, 30u, 16u, 4u, 1u, 1u, 1u },
    /* 0x13: 320x200 256-color graphics (VGA) */
    { 0xA0000u, 0xAFFFFu, VD_CLEAR_GRAPHICS,256u, 64000u, 320u, 200u, VD_BAD_MODE, 40u, 25u,  8u, 8u, 1u, 1u, 1u }
};

static const SPVIDEO_MODE_INFO *lookup_mode(uint8_t mode) {
    uint32_t m = (uint32_t)(mode & 0x7Fu);
    if (m >= SPVIDEO_MODE_COUNT) {
        return 0;
    }
    if (!g_mode_table[m].valid) {
        return 0;
    }
    return &g_mode_table[m];
}

WASM_EXPORT uint32_t spvideo_mode_is_valid(uint8_t mode) {
    return lookup_mode(mode) ? 1u : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_cols(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->cols : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_rows(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->rows : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_char_height(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->char_height : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_bpp(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->bpp : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_colors(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->colors : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_is_graphics(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->is_graphics : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_page_size(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->page_size : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_page_count(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->npages : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_segment(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (info->start_addr >> 4) : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_start_addr(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? info->start_addr : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_end_addr(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? info->end_addr : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_clear_char(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->clear_char : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_mode_control(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->mode_control : VD_BAD_MODE;
}

WASM_EXPORT uint32_t spvideo_mode_get_width_px(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->width_px : 0u;
}

WASM_EXPORT uint32_t spvideo_mode_get_height_px(uint8_t mode) {
    const SPVIDEO_MODE_INFO *info = lookup_mode(mode);
    return info ? (uint32_t)info->height_px : 0u;
}

/* ---- CGA 6845 CRTC state (base/video/cga.c) ---- */

static const uint8_t g_cga_status_lengths[4] = { 8u, 18u, 8u, 6u };

/* cga_text_palette[] from base/video/cga.c (lines 893-911) */
static const uint32_t g_cga_text_palette[16] = {
    0x000000u, /* Black         */
    0x2222BBu, /* Blue          */
    0x00AA00u, /* Green         */
    0x00AAAAu, /* Cyan          */
    0xAA0000u, /* Red           */
    0xAA00AAu, /* Magenta       */
    0xAA8800u, /* Brown         */
    0xCCCCCCu, /* White         */
    0x555555u, /* Grey          */
    0x2222EEu, /* Light Blue    */
    0x00EE00u, /* Light Green   */
    0x00EEEEu, /* Light Cyan    */
    0xEE0000u, /* Light Red     */
    0xEE00EEu, /* Light Magenta */
    0xEEEE00u, /* Yellow        */
    0xFFFFFFu  /* Bright White  */
};

static uint8_t  g_cga_index = 0u;
static uint8_t  g_cga_regs[16];
static uint8_t  g_cga_mode_reg = 0x29u;
static uint8_t  g_cga_color_reg = 0x30u;
static uint8_t  g_cga_state = 0u;
static uint8_t  g_cga_sub_state = 0u;
static uint8_t  g_cga_state_count = 8u;
static uint32_t g_cga_gmfudge = 0x12345678u;

static void cga_advance_lfsr(void) {
    uint32_t h = g_cga_gmfudge << 1;
    uint32_t bit = ((h & 0x80000000u) ^ (g_cga_gmfudge & 0x80000000u)) ? 1u : 0u;
    g_cga_gmfudge = h | bit;
}

static uint32_t cga_screen_start_raw(void) {
    return (((uint32_t)g_cga_regs[12] << 8) | (uint32_t)g_cga_regs[13]) % CGA_REGEN_WORDS;
}

static uint32_t cga_chars_per_line(void) {
    uint32_t r1 = (uint32_t)g_cga_regs[1];
    if (r1 == 0u) {
        return 80u;
    }
    return (g_cga_mode_reg & CGA_GRAPH) ? (r1 << 1) : r1;
}

WASM_EXPORT void spvideo_cga_reset(void) {
    zero_bytes(g_cga_regs, 16u);
    g_cga_index = 0u;
    g_cga_regs[1] = 80u;   /* R1_horizontal_displayed = 80 */
    g_cga_regs[6] = 25u;   /* R6_vertical_displayed = 25 */
    g_cga_regs[8] = 2u;    /* R8_interlace = 2 */
    g_cga_regs[9] = 7u;    /* R9_max_scan_line_addr = 7 */
    g_cga_regs[10] = 6u;   /* Ra_cursor_start */
    g_cga_regs[11] = 7u;   /* Rb_cursor_end */
    g_cga_mode_reg = 0x29u;
    g_cga_color_reg = 0x30u;
    g_cga_state = 0u;
    g_cga_sub_state = 0u;
    g_cga_state_count = g_cga_status_lengths[0];
    g_cga_gmfudge = 0x12345678u;
}

WASM_EXPORT void spvideo_cga_outb(uint32_t port, uint8_t value) {
    switch (port) {
    case 0x3D0u:
    case 0x3D2u:
    case 0x3D4u:
    case 0x3D6u:
        g_cga_index = (uint8_t)(value & 0x0Fu);
        break;
    case 0x3D1u:
    case 0x3D3u:
    case 0x3D5u:
    case 0x3D7u:
        switch (g_cga_index) {
        case 0x01u:
            g_cga_regs[1] = (value > 80u) ? 80u : value;
            break;
        case 0x08u:
            g_cga_regs[8] = 2u;
            break;
        case 0x0Bu:
            g_cga_regs[11] = (uint8_t)(value & CURSOR_USED_BITS);
            break;
        default:
            g_cga_regs[g_cga_index] = value;
            break;
        }
        break;
    case 0x3D8u:
        g_cga_mode_reg = value;
        break;
    case 0x3D9u:
        g_cga_color_reg = (uint8_t)(value & CGA_COLOR_MASK);
        break;
    default:
        break;
    }
}

WASM_EXPORT uint32_t spvideo_cga_inb(uint32_t port) {
    uint32_t status;
    if (port == 0x3DAu) {
        if (g_cga_state_count > 0u) {
            g_cga_state_count--;
        }
        switch (g_cga_state) {
        case 0u:
            if (g_cga_state_count == 0u) {
                cga_advance_lfsr();
                g_cga_state_count = (uint8_t)(g_cga_status_lengths[1] + (g_cga_gmfudge & 3u));
                g_cga_state = 1u;
            }
            return 0xF1u;
        case 1u:
            if (g_cga_state_count == 0u) {
                cga_advance_lfsr();
                g_cga_state_count = (uint8_t)(g_cga_status_lengths[2] + (g_cga_gmfudge & 3u));
                g_cga_state = 2u;
                g_cga_sub_state = 2u;
            }
            if (g_cga_sub_state == 0u) {
                status = 0xF0u;
                g_cga_sub_state = 1u;
            } else if (g_cga_sub_state == 1u) {
                status = 0xF0u;
                g_cga_sub_state = 2u;
            } else {
                status = 0xF1u;
                g_cga_sub_state = 0u;
            }
            return status;
        case 2u:
            if (g_cga_state_count == 0u) {
                cga_advance_lfsr();
                g_cga_state_count = (uint8_t)(g_cga_status_lengths[3] + (g_cga_gmfudge & 3u));
                g_cga_state = 3u;
            }
            return 0xF1u;
        default:
            if (g_cga_state_count == 0u) {
                cga_advance_lfsr();
                g_cga_state_count = (uint8_t)(g_cga_status_lengths[0] + (g_cga_gmfudge & 3u));
                g_cga_state = 0u;
            }
            return 0xF9u;
        }
    }
    if (port == 0x3D4u) {
        return (uint32_t)g_cga_index;
    }
    if ((port & 0xFFF9u) == 0x3D1u) {
        return (uint32_t)g_cga_regs[g_cga_index];
    }
    if (port == 0x3D8u) {
        return (uint32_t)g_cga_mode_reg;
    }
    if (port == 0x3D9u) {
        return (uint32_t)g_cga_color_reg;
    }
    return 0xFFu;
}

WASM_EXPORT uint32_t spvideo_cga_get_mode_reg(void) {
    return (uint32_t)g_cga_mode_reg;
}

WASM_EXPORT uint32_t spvideo_cga_get_color_reg(void) {
    return (uint32_t)g_cga_color_reg;
}

WASM_EXPORT uint32_t spvideo_cga_get_display_enabled(void) {
    return (g_cga_mode_reg & CGA_VIDEO_ENABLE) ? 1u : 0u;
}

WASM_EXPORT uint32_t spvideo_cga_get_is_graphics(void) {
    return (g_cga_mode_reg & CGA_GRAPH) ? 1u : 0u;
}

WASM_EXPORT uint32_t spvideo_cga_get_is_bw(void) {
    return (g_cga_mode_reg & CGA_BW_ENABLE) ? 1u : 0u;
}

WASM_EXPORT uint32_t spvideo_cga_get_bg_col_mask(void) {
    return (g_cga_mode_reg & CGA_BLINK_ENABLE) ? 0x70u : 0xF0u;
}

WASM_EXPORT uint32_t spvideo_cga_get_derived_mode(void) {
    uint32_t color_select = (g_cga_mode_reg & CGA_BW_ENABLE) ? 0u : 1u;
    if (g_cga_mode_reg == CGA_RESET) {
        return VD_BAD_MODE;
    }
    if (g_cga_mode_reg & CGA_GRAPH) {
        if (g_cga_mode_reg & CGA_GRAPH_640x200) {
            return 6u;
        }
        return color_select ? 4u : 5u;
    }
    if (g_cga_mode_reg & CGA_ALPHA_80x25) {
        return color_select ? 3u : 2u;
    }
    return color_select ? 1u : 0u;
}

WASM_EXPORT uint32_t spvideo_cga_get_cursor_visible(void) {
    if (g_cga_mode_reg & CGA_GRAPH) {
        return 0u;
    }
    if (g_cga_regs[10] & CURSOR_NON_DISPLAY_BIT) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t spvideo_cga_get_cursor_start(void) {
    return (uint32_t)(g_cga_regs[10] & CURSOR_USED_BITS);
}

WASM_EXPORT uint32_t spvideo_cga_get_cursor_end(void) {
    return (uint32_t)(g_cga_regs[11] & CURSOR_USED_BITS);
}

WASM_EXPORT uint32_t spvideo_cga_get_screen_start(void) {
    return cga_screen_start_raw();
}

WASM_EXPORT uint32_t spvideo_cga_encode_cursor_offset(uint32_t screen_start, uint32_t cols, uint32_t col, uint32_t row) {
    return (screen_start + row * cols + col) & 0xFFFFu;
}

WASM_EXPORT uint32_t spvideo_cga_decode_cursor_col(uint32_t cursor_offset, uint32_t screen_start, uint32_t cols) {
    uint32_t rel;
    if (cols == 0u) {
        return 0u;
    }
    rel = (cursor_offset - screen_start) & 0xFFFFu;
    return rel % cols;
}

WASM_EXPORT uint32_t spvideo_cga_decode_cursor_row(uint32_t cursor_offset, uint32_t screen_start, uint32_t cols) {
    uint32_t rel;
    if (cols == 0u) {
        return 0u;
    }
    rel = (cursor_offset - screen_start) & 0xFFFFu;
    return rel / cols;
}

WASM_EXPORT void spvideo_cga_set_cursor_pos(uint32_t col, uint32_t row) {
    uint32_t cols = cga_chars_per_line();
    uint32_t off = spvideo_cga_encode_cursor_offset(cga_screen_start_raw(), cols, col, row);
    g_cga_regs[14] = (uint8_t)((off >> 8) & 0xFFu);
    g_cga_regs[15] = (uint8_t)(off & 0xFFu);
}

WASM_EXPORT uint32_t spvideo_cga_get_cursor_col(void) {
    uint32_t off = ((uint32_t)g_cga_regs[14] << 8) | (uint32_t)g_cga_regs[15];
    return spvideo_cga_decode_cursor_col(off, cga_screen_start_raw(), cga_chars_per_line());
}

WASM_EXPORT uint32_t spvideo_cga_get_cursor_row(void) {
    uint32_t off = ((uint32_t)g_cga_regs[14] << 8) | (uint32_t)g_cga_regs[15];
    return spvideo_cga_decode_cursor_row(off, cga_screen_start_raw(), cga_chars_per_line());
}

WASM_EXPORT uint32_t spvideo_cga_get_text_palette_rgb(uint8_t index) {
    return g_cga_text_palette[index & 0x0Fu];
}

/* ---- INT 10h text-mode BDA cell math (base/video/video.c) ---- */

WASM_EXPORT uint32_t spvideo_bda_page_offset(uint32_t col, uint32_t row, uint32_t cols) {
    return (row * cols + col) << 1;
}

WASM_EXPORT uint32_t spvideo_bda_regen_offset(uint32_t page, uint32_t page_size, uint32_t col, uint32_t row, uint32_t cols) {
    return page * page_size + spvideo_bda_page_offset(col, row, cols);
}

WASM_EXPORT uint32_t spvideo_bda_high_offset(uint32_t col, uint32_t row) {
    return row * ONELINEOFF + col;
}

WASM_EXPORT uint32_t spvideo_bda_medium_offset(uint32_t col, uint32_t row) {
    return row * ONELINEOFF + (col << 1);
}

WASM_EXPORT uint32_t spvideo_bda_page_count_for_bytes(uint32_t vram_bytes, uint32_t page_size) {
    if (page_size == 0u) {
        return 0u;
    }
    return vram_bytes / page_size;
}

/*
 * Clamps an INT 10h AH=06h/07h scroll window rectangle against (rows, cols).
 * Writes 7 bytes into g_io_buf:
 *   [0] top, [1] left, [2] bottom, [3] right, [4] rowsdiff, [5] colsdiff, [6] valid.
 */
WASM_EXPORT uint32_t spvideo_bda_clamp_scroll_rect(
    uint32_t top,
    uint32_t left,
    uint32_t bottom,
    uint32_t right,
    uint32_t rows,
    uint32_t cols
) {
    uint32_t rowsdiff;
    uint32_t colsdiff;

    zero_bytes(g_io_buf, 7u);
    if (rows == 0u || cols == 0u) {
        return 0u;
    }
    if (top >= rows) {
        top = rows - 1u;
    }
    if (bottom >= rows) {
        bottom = rows - 1u;
    }
    if (left >= cols) {
        left = cols - 1u;
    }
    if (right >= cols) {
        right = cols - 1u;
    }
    if (bottom < top || right < left) {
        return 0u;
    }

    rowsdiff = (bottom - top) + 1u;
    colsdiff = (right - left) + 1u;

    g_io_buf[0] = (uint8_t)top;
    g_io_buf[1] = (uint8_t)left;
    g_io_buf[2] = (uint8_t)bottom;
    g_io_buf[3] = (uint8_t)right;
    g_io_buf[4] = (uint8_t)rowsdiff;
    g_io_buf[5] = (uint8_t)colsdiff;
    g_io_buf[6] = 1u;
    return 1u;
}

/* ---- EGA/VGA 64-color palette & attribute controller ---- */

static const uint8_t g_default_ega_ac_palette[16] = {
    0x00u, 0x01u, 0x02u, 0x03u, 0x04u, 0x05u, 0x14u, 0x07u,
    0x38u, 0x39u, 0x3Au, 0x3Bu, 0x3Cu, 0x3Du, 0x3Eu, 0x3Fu
};

static uint8_t g_ac_palette[16];
static uint8_t g_ac_overscan = 0u;
static uint8_t g_ac_mode_control = 0x0Cu; /* blink enabled (bit 3) */
static uint8_t g_ac_pixel_pad = 0u;       /* AR14 (register 20) */

WASM_EXPORT uint32_t spvideo_ega64_to_rgb24(uint8_t ega_color) {
    /*
     * EGA 6-bit color layout: bit5=r, bit4=g, bit3=b, bit2=R, bit1=G, bit0=B.
     * Each 2-bit channel (MSB=RGB, LSB=rgb) scales by 0x55 -> 0x00/0x55/0xAA/0xFF.
     */
    uint32_t c = (uint32_t)(ega_color & 0x3Fu);
    uint32_t r2 = ((c & 0x04u) >> 1) | ((c & 0x20u) >> 5);
    uint32_t g2 = (c & 0x02u) | ((c & 0x10u) >> 4);
    uint32_t b2 = ((c & 0x01u) << 1) | ((c & 0x08u) >> 3);
    uint32_t r = r2 * 0x55u;
    uint32_t g = g2 * 0x55u;
    uint32_t b = b2 * 0x55u;
    return (r << 16) | (g << 8) | b;
}

static uint32_t quantize_2bit(uint32_t v) {
    uint32_t q = (v + 0x2Au) / 0x55u;
    return (q > 3u) ? 3u : q;
}

WASM_EXPORT uint32_t spvideo_rgb24_to_ega64(uint8_t r, uint8_t g, uint8_t b) {
    uint32_t r2 = quantize_2bit((uint32_t)r);
    uint32_t g2 = quantize_2bit((uint32_t)g);
    uint32_t b2 = quantize_2bit((uint32_t)b);
    return ((r2 & 1u) << 5) | ((g2 & 1u) << 4) | ((b2 & 1u) << 3) |
           ((r2 & 2u) << 1) | (g2 & 2u) | ((b2 & 2u) >> 1);
}

/* greyify() from base/video/vga_vide.c (lines 99-107) */
WASM_EXPORT uint32_t spvideo_greyify_rgb24(uint8_t r, uint8_t g, uint8_t b) {
    uint32_t grey = (30u * (uint32_t)r + 59u * (uint32_t)g + 11u * (uint32_t)b) / 100u;
    if (grey > 255u) {
        grey = 255u;
    }
    return (grey << 16) | (grey << 8) | grey;
}

WASM_EXPORT void spvideo_ac_reset(void) {
    uint32_t i;
    for (i = 0u; i < 16u; i++) {
        g_ac_palette[i] = g_default_ega_ac_palette[i];
    }
    g_ac_overscan = 0u;
    g_ac_mode_control = 0x0Cu;
    g_ac_pixel_pad = 0u;
}

WASM_EXPORT void spvideo_ac_set_palette(uint8_t index, uint8_t ega_color) {
    g_ac_palette[index & 0x0Fu] = (uint8_t)(ega_color & 0x3Fu);
}

WASM_EXPORT uint32_t spvideo_ac_get_palette(uint8_t index) {
    return (uint32_t)g_ac_palette[index & 0x0Fu];
}

WASM_EXPORT uint32_t spvideo_ac_get_palette_rgb24(uint8_t index) {
    return spvideo_ega64_to_rgb24(g_ac_palette[index & 0x0Fu]);
}

WASM_EXPORT void spvideo_ac_set_overscan(uint8_t ega_color) {
    g_ac_overscan = (uint8_t)(ega_color & 0x3Fu);
}

WASM_EXPORT uint32_t spvideo_ac_get_overscan(void) {
    return (uint32_t)g_ac_overscan;
}

WASM_EXPORT void spvideo_ac_set_mode_control(uint8_t value) {
    g_ac_mode_control = value;
}

WASM_EXPORT uint32_t spvideo_ac_get_mode_control(void) {
    return (uint32_t)g_ac_mode_control;
}

WASM_EXPORT void spvideo_ac_set_blink_enable(uint8_t enable) {
    g_ac_mode_control = (uint8_t)((g_ac_mode_control & 0xF7u) | ((enable & 1u) << 3));
}

WASM_EXPORT uint32_t spvideo_ac_get_bg_col_mask(void) {
    return (g_ac_mode_control & 0x08u) ? 0x70u : 0xF0u;
}

/*
 * INT 10h AH=10h AL=13h from base/video/vga_vide.c (lines 515-535):
 *   BL=0: BH bit 0 selects AR10 bit 7 (0 = 4 pages of 64 colors, 1 = 16 pages of 16 colors).
 *   BL=1: BH selects the active palette page written to AR14 (pixel padding reg 20).
 */
WASM_EXPORT void spvideo_ac_set_paging_mode(uint8_t subfunc, uint8_t value) {
    if (subfunc == 0u) {
        g_ac_mode_control = (uint8_t)((g_ac_mode_control & 0x7Fu) | ((value & 1u) << 7));
    } else if (g_ac_mode_control & 0x80u) {
        g_ac_pixel_pad = (uint8_t)(value & 0x0Fu);
    } else {
        g_ac_pixel_pad = (uint8_t)((value & 0x03u) << 2);
    }
}

WASM_EXPORT uint32_t spvideo_ac_get_pixel_pad(void) {
    return (uint32_t)g_ac_pixel_pad;
}

WASM_EXPORT uint32_t spvideo_ac_resolve_color(uint8_t attr_index) {
    uint32_t raw = (uint32_t)g_ac_palette[attr_index & 0x0Fu];
    if (g_ac_mode_control & 0x80u) {
        raw = (raw & 0x0Fu) | (((uint32_t)g_ac_pixel_pad & 0x0Fu) << 4);
    } else {
        raw = (raw & 0x3Fu) | (((uint32_t)g_ac_pixel_pad & 0x0Cu) << 4);
    }
    return raw & 0xFFu;
}
