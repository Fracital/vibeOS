/*
 * NT 5.1 (Windows XP SP1) VGA Miniport Driver (vga.sys /
 * drivers/video/ms/vga/mini) mode table, CRTC/Sequencer/GC/Attribute
 * register decode, write-mode 0/1/2/3 pixel transform helpers, DAC 6-bit
 * <-> 8-bit palette conversion, and 80x25 text-mode cell/attribute helpers
 * ported to freestanding C->WASM.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/drivers/video/ms/vga/mini/:
 *   - vga.h:
 *       MEM_VGA (0xA0000), MEM_VGA_SIZE (0x20000),
 *       VGA_BASE_IO_PORT (0x3B0), VGA_MAX_IO_PORT (0x3DF),
 *       port offsets (ATT_ADDRESS_PORT 0x10, SEQ_ADDRESS_PORT 0x14,
 *       DAC_ADDRESS_WRITE_PORT 0x18, DAC_DATA_REG_PORT 0x19,
 *       GRAPH_ADDRESS_PORT 0x1E, CRTC_ADDRESS_PORT_COLOR 0x24),
 *       indexed register offsets (IND_CURSOR_START 0x0A,
 *       IND_CURSOR_END 0x0B, IND_CURSOR_HIGH_LOC 0x0E,
 *       IND_CURSOR_LOW_LOC 0x0F, IND_VSYNC_END 0x11,
 *       IND_SET_RESET_ENABLE 0x01, IND_DATA_ROTATE 0x03,
 *       IND_READ_MAP 0x04, IND_GRAPH_MODE 0x05, IND_GRAPH_MISC 0x06,
 *       IND_BIT_MASK 0x08, IND_SYNC_RESET 0x00, IND_MAP_MASK 0x02,
 *       IND_MEMORY_MODE 0x04, IND_CRTC_PROTECT 0x11),
 *       GRAPH_ADDR_MASK (0x0F), SEQ_ADDR_MASK (0x07),
 *       CHAIN4_MASK (0x08), VIDEO_ENABLE (0x20),
 *       VGA_NUM_SEQUENCER_PORTS (5), VGA_NUM_CRTC_PORTS (25),
 *       VGA_NUM_GRAPH_CONT_PORTS (9), VGA_NUM_ATTRIB_CONT_PORTS (21),
 *       VGA_NUM_DAC_ENTRIES (256), VIDEOMODE.
 *   - vgadata.c:
 *       ModesVGA[] (Mode 0x03 720x400, Mode 0x03 640x350, Mode 0x12
 *       640x480x4bpp, Mode X 320x200/320x240/320x400/320x480,
 *       800x600x4bpp), ModeX240[], EnableA000Data[], DisableA000Color[].
 *   - cmdcnst.h and modeset.c:
 *       EOD (0x00), INOUT (0x10), METAOUT (0x20), NCMD (0xF0),
 *       OB/OBM/OW/OWM/IB/IBM/IW/IWM, INDXOUT/ATCOUT/MASKOUT.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (vga.h) ---- */

#define MEM_VGA                     0x000A0000U
#define MEM_VGA_SIZE                0x00020000U
#define MEM_VGA_TEXT_OFFSET         0x00018000U
#define MEM_VGA_TEXT_BASE           (MEM_VGA + MEM_VGA_TEXT_OFFSET) /* 0xB8000 */

#define VGA_NUM_SEQUENCER_PORTS     5U
#define VGA_NUM_CRTC_PORTS          25U
#define VGA_NUM_GRAPH_CONT_PORTS    9U
#define VGA_NUM_ATTRIB_CONT_PORTS   21U
#define VGA_NUM_DAC_ENTRIES         256U

/* Indexed CRTC register indexes */
#define IND_CRTC_HT                 0x00U
#define IND_CRTC_HDE                0x01U
#define IND_CRTC_VT                 0x06U
#define IND_CRTC_OVERFLOW           0x07U
#define IND_CRTC_MAX_SCAN           0x09U
#define IND_CURSOR_START            0x0AU
#define IND_CURSOR_END              0x0BU
#define IND_START_ADDR_HIGH         0x0CU
#define IND_START_ADDR_LOW          0x0DU
#define IND_CURSOR_HIGH_LOC         0x0EU
#define IND_CURSOR_LOW_LOC          0x0FU
#define IND_VSYNC_END               0x11U
#define IND_CRTC_PROTECT            0x11U
#define IND_CRTC_VDE                0x12U
#define IND_CRTC_OFFSET             0x13U

/* Indexed Sequencer register indexes */
#define IND_SYNC_RESET              0x00U
#define IND_SEQ_CLOCK_MODE          0x01U
#define IND_MAP_MASK                0x02U
#define IND_MEMORY_MODE             0x04U

/* Indexed Graphics Controller register indexes */
#define IND_SET_RESET               0x00U
#define IND_SET_RESET_ENABLE        0x01U
#define IND_DATA_ROTATE             0x03U
#define IND_READ_MAP                0x04U
#define IND_GRAPH_MODE              0x05U
#define IND_GRAPH_MISC              0x06U
#define IND_BIT_MASK                0x08U

#define GRAPH_ADDR_MASK             0x0FU
#define SEQ_ADDR_MASK               0x07U
#define CHAIN4_MASK                 0x08U
#define VIDEO_ENABLE                0x20U

/* VIDEO_MODE_* flags matching ntddvdeo.h / vgadata.c */
#define VIDEO_MODE_COLOR            0x0001U
#define VIDEO_MODE_GRAPHICS         0x0002U
#define VIDEO_MODE_BANKED           0x0004U

/* cmdcnst.h opcodes */
#define CMD_EOD                     0x00U
#define CMD_INOUT                   0x10U
#define CMD_METAOUT                 0x20U
#define CMD_NCMD                    0xF0U

/* ---- Static driver state (no stack bloat, zero imports) ---- */

static uint8_t g_seq[VGA_NUM_SEQUENCER_PORTS];
static uint8_t g_crtc[VGA_NUM_CRTC_PORTS];
static uint8_t g_gc[VGA_NUM_GRAPH_CONT_PORTS];
static uint8_t g_attr[VGA_NUM_ATTRIB_CONT_PORTS];
static uint8_t g_dac[VGA_NUM_DAC_ENTRIES * 3U];
static uint8_t g_misc_out;

/* ---- Standard VGA mode table (vgadata.c ModesVGA[] + 0x13/640x400) ---- */

typedef struct {
    uint32_t bios_mode;
    uint32_t fb_type;
    uint16_t num_planes;
    uint16_t bits_per_plane;
    uint16_t bpp;
    uint16_t cols;
    uint16_t rows;
    uint16_t hres;
    uint16_t vres;
    uint16_t frequency;
    uint16_t stride;
    uint32_t sbytes;
    uint32_t mem_base;
    uint32_t frame_offset;
    uint32_t frame_length;
    uint32_t pixels_per_scan;
} VgaModeEntry;

static const VgaModeEntry g_modes[] = {
    /* 0: Mode 0x03 color text 80x25, 720x400 (9x16 cell) - vgadata.c[0] */
    {
        0x03U, VIDEO_MODE_COLOR | VIDEO_MODE_BANKED,
        4U, 1U, 4U, 80U, 25U, 720U, 400U, 70U, 160U, 0x10000U,
        MEM_VGA, MEM_VGA_TEXT_OFFSET, 0x08000U, 720U
    },
    /* 1: Mode 0x03 EGA color text 80x25, 640x350 (8x14 cell) - vgadata.c[1] */
    {
        0x03U, VIDEO_MODE_COLOR | VIDEO_MODE_BANKED,
        4U, 1U, 4U, 80U, 25U, 640U, 350U, 70U, 160U, 0x10000U,
        MEM_VGA, MEM_VGA_TEXT_OFFSET, 0x08000U, 640U
    },
    /* 2: Mode 0x12 graphics 640x480x4bpp (16 colors) - vgadata.c[2] */
    {
        0x12U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_BANKED,
        4U, 1U, 4U, 80U, 30U, 640U, 480U, 60U, 80U, 0x10000U,
        MEM_VGA, 0x00000U, MEM_VGA_SIZE, 640U
    },
    /* 3: Mode 0x13 graphics 320x200x8bpp (256 colors linear Chain-4) */
    {
        0x13U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS,
        1U, 8U, 8U, 40U, 25U, 320U, 200U, 70U, 320U, 0x10000U,
        MEM_VGA, 0x00000U, 0x10000U, 320U
    },
    /* 4: Mode X 320x240x8bpp (256 colors planar) - vgadata.c ModeX 320x240 */
    {
        0x13U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_BANKED,
        8U, 1U, 8U, 0U, 0U, 320U, 240U, 60U, 80U, 0x10000U,
        MEM_VGA, 0x00000U, MEM_VGA_SIZE, 320U
    },
    /* 5: Mode X 320x400x8bpp (256 colors planar) - vgadata.c */
    {
        0x13U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_BANKED,
        8U, 1U, 8U, 0U, 0U, 320U, 400U, 70U, 80U, 0x10000U,
        MEM_VGA, 0x00000U, MEM_VGA_SIZE, 320U
    },
    /* 6: Mode X 320x480x8bpp (256 colors planar) - vgadata.c */
    {
        0x13U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_BANKED,
        8U, 1U, 8U, 0U, 0U, 320U, 480U, 60U, 80U, 0x10000U,
        MEM_VGA, 0x00000U, MEM_VGA_SIZE, 320U
    },
    /* 7: VESA Mode 0x100 640x400x8bpp (256 colors banked/linear) */
    {
        0x100U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_BANKED,
        1U, 8U, 8U, 80U, 25U, 640U, 400U, 70U, 640U, 0x40000U,
        MEM_VGA, 0x00000U, 0x10000U, 640U
    },
    /* 8: VESA Mode 0x102 800x600x4bpp (16 colors) - vgadata.c last static */
    {
        0x102U, VIDEO_MODE_COLOR | VIDEO_MODE_GRAPHICS | VIDEO_MODE_BANKED,
        4U, 1U, 4U, 100U, 37U, 800U, 600U, 60U, 100U, 0x10000U,
        MEM_VGA, 0x00000U, MEM_VGA_SIZE, 800U
    }
};

#define NUM_VGA_MODES (sizeof(g_modes) / sizeof(g_modes[0]))

/* ---- Internal helpers ---- */

static uint8_t ror8(uint8_t val, uint8_t count) {
    uint8_t r = count & 7U;
    if (r == 0U) {
        return val;
    }
    return (uint8_t)((val >> r) | (val << (8U - r)));
}

static uint8_t apply_alu(uint8_t data, uint8_t latch, uint8_t op) {
    switch (op & 3U) {
        case 1U: return (uint8_t)(data & latch);
        case 2U: return (uint8_t)(data | latch);
        case 3U: return (uint8_t)(data ^ latch);
        default: return data;
    }
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

/* ---- Mode table exports ---- */

WASM_EXPORT uint32_t vgamini_mode_count(void) {
    return (uint32_t)NUM_VGA_MODES;
}

WASM_EXPORT uint32_t vgamini_mode_find_by_bios(uint32_t bios_mode) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)NUM_VGA_MODES; i++) {
        if (g_modes[i].bios_mode == bios_mode) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t vgamini_mode_find_by_res(uint32_t width, uint32_t height, uint32_t bpp) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)NUM_VGA_MODES; i++) {
        if (g_modes[i].hres == width && g_modes[i].vres == height && g_modes[i].bpp == bpp) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t vgamini_mode_bios_num(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].bios_mode : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t vgamini_mode_width(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].hres : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_height(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].vres : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_bpp(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].bpp : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_num_planes(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].num_planes : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_bits_per_plane(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].bits_per_plane : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_cols(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].cols : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_rows(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].rows : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_freq(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].frequency : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_stride(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? (uint32_t)g_modes[idx].stride : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_is_graphics(uint32_t idx) {
    if (idx >= (uint32_t)NUM_VGA_MODES) {
        return 0U;
    }
    return (g_modes[idx].fb_type & VIDEO_MODE_GRAPHICS) ? 1U : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_is_color(uint32_t idx) {
    if (idx >= (uint32_t)NUM_VGA_MODES) {
        return 0U;
    }
    return (g_modes[idx].fb_type & VIDEO_MODE_COLOR) ? 1U : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_flags(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].fb_type : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_mem_base(uint32_t idx) {
    if (idx >= (uint32_t)NUM_VGA_MODES) {
        return 0U;
    }
    return g_modes[idx].mem_base + g_modes[idx].frame_offset;
}

WASM_EXPORT uint32_t vgamini_mode_mem_raw_base(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].mem_base : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_frame_offset(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].frame_offset : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_frame_length(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].frame_length : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_sbytes(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].sbytes : 0U;
}

WASM_EXPORT uint32_t vgamini_mode_pixels_per_scan(uint32_t idx) {
    return (idx < (uint32_t)NUM_VGA_MODES) ? g_modes[idx].pixels_per_scan : 0U;
}

/* ---- Register state reset ---- */

WASM_EXPORT void vgamini_reset_regs(void) {
    zero_bytes(g_seq, VGA_NUM_SEQUENCER_PORTS);
    zero_bytes(g_crtc, VGA_NUM_CRTC_PORTS);
    zero_bytes(g_gc, VGA_NUM_GRAPH_CONT_PORTS);
    zero_bytes(g_attr, VGA_NUM_ATTRIB_CONT_PORTS);
    zero_bytes(g_dac, VGA_NUM_DAC_ENTRIES * 3U);
    g_misc_out = 0U;
}

WASM_EXPORT void vgamini_misc_write(uint8_t value) {
    g_misc_out = value;
}

WASM_EXPORT uint32_t vgamini_misc_read(void) {
    return (uint32_t)g_misc_out;
}

/* ---- CRTC (0x3D4/0x3D5) register & timing encode/decode ---- */

WASM_EXPORT uint32_t vgamini_crtc_is_protected(void) {
    return (g_crtc[IND_CRTC_PROTECT] & 0x80U) ? 1U : 0U;
}

WASM_EXPORT uint32_t vgamini_crtc_write_raw(uint8_t index, uint8_t value) {
    if (index >= VGA_NUM_CRTC_PORTS) {
        return 0U;
    }
    g_crtc[index] = value;
    return 1U;
}

WASM_EXPORT uint32_t vgamini_crtc_write(uint8_t index, uint8_t value) {
    if (index >= VGA_NUM_CRTC_PORTS) {
        return 0U;
    }
    /* IND_CRTC_PROTECT (0x11) bit 7 protects regs 0..7, except reg 7 bit 4. */
    if ((g_crtc[IND_CRTC_PROTECT] & 0x80U) && index <= 7U) {
        if (index == IND_CRTC_OVERFLOW) {
            g_crtc[IND_CRTC_OVERFLOW] =
                (uint8_t)((g_crtc[IND_CRTC_OVERFLOW] & 0xEFU) | (value & 0x10U));
            return 1U;
        }
        return 0U;
    }
    g_crtc[index] = value;
    return 1U;
}

WASM_EXPORT uint32_t vgamini_crtc_read(uint8_t index) {
    if (index >= VGA_NUM_CRTC_PORTS) {
        return 0U;
    }
    return (uint32_t)g_crtc[index];
}

WASM_EXPORT uint32_t vgamini_crtc_decode_ht(uint8_t reg00) {
    return (uint32_t)reg00 + 5U;
}

WASM_EXPORT uint32_t vgamini_crtc_encode_ht(uint32_t total_chars) {
    if (total_chars < 5U) {
        return 0U;
    }
    return (total_chars - 5U) & 0xFFU;
}

WASM_EXPORT uint32_t vgamini_crtc_decode_hde(uint8_t reg01) {
    return (uint32_t)reg01 + 1U;
}

WASM_EXPORT uint32_t vgamini_crtc_encode_hde(uint32_t active_chars) {
    if (active_chars == 0U) {
        return 0U;
    }
    return (active_chars - 1U) & 0xFFU;
}

WASM_EXPORT uint32_t vgamini_crtc_decode_vt(uint8_t reg06, uint8_t overflow07) {
    uint32_t raw = (uint32_t)reg06
        | (((uint32_t)overflow07 & 0x01U) << 8U)
        | (((uint32_t)overflow07 & 0x20U) << 4U);
    return raw + 2U;
}

WASM_EXPORT uint32_t vgamini_crtc_encode_vt(uint32_t total_lines) {
    uint32_t raw = (total_lines >= 2U) ? ((total_lines - 2U) & 0x3FFU) : 0U;
    return raw;
}

WASM_EXPORT uint32_t vgamini_crtc_decode_vde(uint8_t reg12, uint8_t overflow07) {
    uint32_t raw = (uint32_t)reg12
        | (((uint32_t)overflow07 & 0x02U) << 7U)
        | (((uint32_t)overflow07 & 0x40U) << 3U);
    return raw + 1U;
}

WASM_EXPORT uint32_t vgamini_crtc_encode_vde(uint32_t active_lines) {
    uint32_t raw = (active_lines >= 1U) ? ((active_lines - 1U) & 0x3FFU) : 0U;
    return raw;
}

WASM_EXPORT uint32_t vgamini_crtc_overflow_for_vt_vde(
    uint32_t vt_lines,
    uint32_t vde_lines,
    uint8_t base_ovf
) {
    uint32_t vt_raw = vgamini_crtc_encode_vt(vt_lines);
    uint32_t vde_raw = vgamini_crtc_encode_vde(vde_lines);
    uint8_t ovf = (uint8_t)(base_ovf & 0x9CU); /* clear bits 0,1,5,6 */
    if (vt_raw & 0x100U) {
        ovf |= 0x01U;
    }
    if (vt_raw & 0x200U) {
        ovf |= 0x20U;
    }
    if (vde_raw & 0x100U) {
        ovf |= 0x02U;
    }
    if (vde_raw & 0x200U) {
        ovf |= 0x40U;
    }
    return (uint32_t)ovf;
}

WASM_EXPORT uint32_t vgamini_crtc_calc_start_address(uint8_t reg0c, uint8_t reg0d) {
    return (((uint32_t)reg0c) << 8U) | (uint32_t)reg0d;
}

WASM_EXPORT void vgamini_crtc_set_start_address(uint32_t addr) {
    g_crtc[IND_START_ADDR_HIGH] = (uint8_t)((addr >> 8U) & 0xFFU);
    g_crtc[IND_START_ADDR_LOW] = (uint8_t)(addr & 0xFFU);
}

WASM_EXPORT uint32_t vgamini_crtc_get_start_address(void) {
    return vgamini_crtc_calc_start_address(
        g_crtc[IND_START_ADDR_HIGH],
        g_crtc[IND_START_ADDR_LOW]
    );
}

WASM_EXPORT uint32_t vgamini_crtc_calc_cursor_location(uint8_t reg0e, uint8_t reg0f) {
    return (((uint32_t)reg0e) << 8U) | (uint32_t)reg0f;
}

WASM_EXPORT void vgamini_crtc_set_cursor_location(uint32_t loc) {
    g_crtc[IND_CURSOR_HIGH_LOC] = (uint8_t)((loc >> 8U) & 0xFFU);
    g_crtc[IND_CURSOR_LOW_LOC] = (uint8_t)(loc & 0xFFU);
}

WASM_EXPORT uint32_t vgamini_crtc_get_cursor_location(void) {
    return vgamini_crtc_calc_cursor_location(
        g_crtc[IND_CURSOR_HIGH_LOC],
        g_crtc[IND_CURSOR_LOW_LOC]
    );
}

WASM_EXPORT uint32_t vgamini_crtc_decode_cursor_start(uint8_t reg0a) {
    return (uint32_t)(reg0a & 0x1FU);
}

WASM_EXPORT uint32_t vgamini_crtc_decode_cursor_disabled(uint8_t reg0a) {
    return (reg0a & 0x20U) ? 1U : 0U;
}

WASM_EXPORT uint32_t vgamini_crtc_decode_cursor_end(uint8_t reg0b) {
    return (uint32_t)(reg0b & 0x1FU);
}

WASM_EXPORT uint32_t vgamini_crtc_encode_cursor_shape(
    uint8_t start_line,
    uint8_t end_line,
    uint8_t disabled
) {
    uint8_t reg0a = (uint8_t)((start_line & 0x1FU) | (disabled ? 0x20U : 0x00U));
    uint8_t reg0b = (uint8_t)(end_line & 0x1FU);
    return (uint32_t)reg0a | (((uint32_t)reg0b) << 8U);
}

WASM_EXPORT uint32_t vgamini_crtc_active_width_chars(void) {
    return vgamini_crtc_decode_hde(g_crtc[IND_CRTC_HDE]);
}

WASM_EXPORT uint32_t vgamini_crtc_active_width_px(uint32_t char_width_px) {
    uint32_t cw = char_width_px;
    if (cw == 0U) {
        cw = (g_seq[IND_SEQ_CLOCK_MODE] & 0x01U) ? 8U : 9U;
    }
    return vgamini_crtc_decode_hde(g_crtc[IND_CRTC_HDE]) * cw;
}

WASM_EXPORT uint32_t vgamini_crtc_active_height_px(uint32_t apply_scan_doubling) {
    uint32_t vde = vgamini_crtc_decode_vde(g_crtc[IND_CRTC_VDE], g_crtc[IND_CRTC_OVERFLOW]);
    if (apply_scan_doubling) {
        uint8_t ms = g_crtc[IND_CRTC_MAX_SCAN];
        /* VGA graphics double-scan uses bit 7 (0x80) or MaxScanLine == 1 (0x41 in Mode 13h/ModeX240). */
        if ((ms & 0x80U) || (ms & 0x1FU) == 1U) {
            vde >>= 1U;
        }
    }
    return vde;
}

WASM_EXPORT uint32_t vgamini_crtc_active_resolution(uint32_t char_width_px) {
    uint32_t w = vgamini_crtc_active_width_px(char_width_px);
    uint32_t h = vgamini_crtc_active_height_px(1U);
    return ((w & 0xFFFFU) << 16U) | (h & 0xFFFFU);
}

/* ---- Sequencer (0x3C4/0x3C5), GC (0x3CE/0x3CF), Attribute (0x3C0) ---- */

WASM_EXPORT uint32_t vgamini_seq_write(uint8_t index, uint8_t value) {
    uint8_t idx = index & SEQ_ADDR_MASK;
    if (idx >= VGA_NUM_SEQUENCER_PORTS) {
        return 0U;
    }
    g_seq[idx] = value;
    return 1U;
}

WASM_EXPORT uint32_t vgamini_seq_read(uint8_t index) {
    uint8_t idx = index & SEQ_ADDR_MASK;
    if (idx >= VGA_NUM_SEQUENCER_PORTS) {
        return 0U;
    }
    return (uint32_t)g_seq[idx];
}

WASM_EXPORT uint32_t vgamini_seq_get_map_mask(void) {
    return (uint32_t)(g_seq[IND_MAP_MASK] & 0x0FU);
}

WASM_EXPORT uint32_t vgamini_seq_is_chain4(void) {
    return (g_seq[IND_MEMORY_MODE] & CHAIN4_MASK) ? 1U : 0U;
}

WASM_EXPORT uint32_t vgamini_seq_get_memory_mode(void) {
    return (uint32_t)g_seq[IND_MEMORY_MODE];
}

WASM_EXPORT uint32_t vgamini_gc_write(uint8_t index, uint8_t value) {
    uint8_t idx = index & GRAPH_ADDR_MASK;
    if (idx >= VGA_NUM_GRAPH_CONT_PORTS) {
        return 0U;
    }
    g_gc[idx] = value;
    return 1U;
}

WASM_EXPORT uint32_t vgamini_gc_read(uint8_t index) {
    uint8_t idx = index & GRAPH_ADDR_MASK;
    if (idx >= VGA_NUM_GRAPH_CONT_PORTS) {
        return 0U;
    }
    return (uint32_t)g_gc[idx];
}

WASM_EXPORT uint32_t vgamini_gc_get_set_reset(void) {
    return (uint32_t)(g_gc[IND_SET_RESET] & 0x0FU);
}

WASM_EXPORT uint32_t vgamini_gc_get_enable_sr(void) {
    return (uint32_t)(g_gc[IND_SET_RESET_ENABLE] & 0x0FU);
}

WASM_EXPORT uint32_t vgamini_gc_get_data_rotate(void) {
    return (uint32_t)(g_gc[IND_DATA_ROTATE] & 0x07U);
}

WASM_EXPORT uint32_t vgamini_gc_get_alu_op(void) {
    return (uint32_t)((g_gc[IND_DATA_ROTATE] >> 3U) & 0x03U);
}

WASM_EXPORT uint32_t vgamini_gc_get_read_map(void) {
    return (uint32_t)(g_gc[IND_READ_MAP] & 0x03U);
}

WASM_EXPORT uint32_t vgamini_gc_get_write_mode(void) {
    return (uint32_t)(g_gc[IND_GRAPH_MODE] & 0x03U);
}

WASM_EXPORT uint32_t vgamini_gc_get_read_mode(void) {
    return (uint32_t)((g_gc[IND_GRAPH_MODE] >> 3U) & 0x01U);
}

WASM_EXPORT uint32_t vgamini_gc_get_bit_mask(void) {
    return (uint32_t)g_gc[IND_BIT_MASK];
}

WASM_EXPORT uint32_t vgamini_attr_write(uint8_t index, uint8_t value) {
    uint8_t idx = index & 0x1FU;
    if (idx >= VGA_NUM_ATTRIB_CONT_PORTS) {
        return 0U;
    }
    g_attr[idx] = value;
    return 1U;
}

WASM_EXPORT uint32_t vgamini_attr_read(uint8_t index) {
    uint8_t idx = index & 0x1FU;
    if (idx >= VGA_NUM_ATTRIB_CONT_PORTS) {
        return 0U;
    }
    return (uint32_t)g_attr[idx];
}

/*
 * Graphics Controller write-mode 0/1/2/3 pixel transform across all 4 planes.
 * Returns packed 32-bit word: (plane3 << 24) | (plane2 << 16) | (plane1 << 8) | plane0.
 */
WASM_EXPORT uint32_t vgamini_gc_write_mode_pixel(
    uint8_t write_mode,
    uint8_t cpu_data,
    uint32_t latch32,
    uint8_t plane_mask,
    uint8_t set_reset,
    uint8_t enable_sr,
    uint8_t data_rotate,
    uint8_t bit_mask
) {
    uint8_t rot = data_rotate & 0x07U;
    uint8_t alu = (uint8_t)((data_rotate >> 3U) & 0x03U);
    uint8_t mode = write_mode & 0x03U;
    uint8_t rotated = ror8(cpu_data, rot);
    uint32_t out = 0U;
    uint32_t p;

    for (p = 0U; p < 4U; p++) {
        uint8_t shift = (uint8_t)(p * 8U);
        uint8_t latch_p = (uint8_t)((latch32 >> shift) & 0xFFU);
        uint8_t pbit = (uint8_t)(1U << p);
        uint8_t res = latch_p;

        if (plane_mask & pbit) {
            uint8_t sr_val = (set_reset & pbit) ? 0xFFU : 0x00U;
            if (mode == 0U) {
                uint8_t src = (enable_sr & pbit) ? sr_val : rotated;
                uint8_t alu_out = apply_alu(src, latch_p, alu);
                res = (uint8_t)((alu_out & bit_mask) | (latch_p & (uint8_t)(~bit_mask)));
            } else if (mode == 1U) {
                res = latch_p;
            } else if (mode == 2U) {
                uint8_t src = (cpu_data & pbit) ? 0xFFU : 0x00U;
                uint8_t alu_out = apply_alu(src, latch_p, alu);
                res = (uint8_t)((alu_out & bit_mask) | (latch_p & (uint8_t)(~bit_mask)));
            } else {
                uint8_t eff_mask = (uint8_t)(rotated & bit_mask);
                res = (uint8_t)((sr_val & eff_mask) | (latch_p & (uint8_t)(~eff_mask)));
            }
        }
        out |= ((uint32_t)res) << shift;
    }

    return out;
}

WASM_EXPORT uint32_t vgamini_gc_write_using_regs(uint8_t cpu_data, uint32_t latch32) {
    return vgamini_gc_write_mode_pixel(
        (uint8_t)(g_gc[IND_GRAPH_MODE] & 0x03U),
        cpu_data,
        latch32,
        (uint8_t)(g_seq[IND_MAP_MASK] & 0x0FU),
        (uint8_t)(g_gc[IND_SET_RESET] & 0x0FU),
        (uint8_t)(g_gc[IND_SET_RESET_ENABLE] & 0x0FU),
        g_gc[IND_DATA_ROTATE],
        g_gc[IND_BIT_MASK]
    );
}

WASM_EXPORT uint32_t vgamini_gc_read_mode0(uint32_t latch32, uint8_t read_map) {
    return (latch32 >> ((uint32_t)(read_map & 3U) * 8U)) & 0xFFU;
}

WASM_EXPORT uint32_t vgamini_gc_read_mode1(
    uint32_t latch32,
    uint8_t color_compare,
    uint8_t color_dont_care
) {
    uint8_t match = 0xFFU;
    uint32_t p;
    for (p = 0U; p < 4U; p++) {
        uint8_t pbit = (uint8_t)(1U << p);
        if (color_dont_care & pbit) {
            uint8_t plane_val = (uint8_t)((latch32 >> (p * 8U)) & 0xFFU);
            uint8_t expected = (color_compare & pbit) ? 0xFFU : 0x00U;
            match &= (uint8_t)(~(plane_val ^ expected));
        }
    }
    return (uint32_t)match;
}

/* ---- DAC 6-bit (0..63) <-> 8-bit RGB (0..255) palette helpers ---- */

WASM_EXPORT uint32_t vgamini_dac_6to8(uint8_t v6) {
    uint8_t c = v6 & 0x3FU;
    return (uint32_t)((c << 2U) | (c >> 4U));
}

WASM_EXPORT uint32_t vgamini_dac_8to6(uint8_t v8) {
    return (uint32_t)((v8 >> 2U) & 0x3FU);
}

WASM_EXPORT uint32_t vgamini_dac_rgb6_to_rgb888(uint8_t r6, uint8_t g6, uint8_t b6) {
    return (vgamini_dac_6to8(r6) << 16U)
        | (vgamini_dac_6to8(g6) << 8U)
        | vgamini_dac_6to8(b6);
}

WASM_EXPORT uint32_t vgamini_dac_rgb888_to_rgb6(uint32_t rgb888) {
    uint32_t r6 = vgamini_dac_8to6((uint8_t)((rgb888 >> 16U) & 0xFFU));
    uint32_t g6 = vgamini_dac_8to6((uint8_t)((rgb888 >> 8U) & 0xFFU));
    uint32_t b6 = vgamini_dac_8to6((uint8_t)(rgb888 & 0xFFU));
    return (r6 << 16U) | (g6 << 8U) | b6;
}

WASM_EXPORT void vgamini_dac_set_entry(uint8_t index, uint8_t r6, uint8_t g6, uint8_t b6) {
    uint32_t off = (uint32_t)index * 3U;
    g_dac[off] = (uint8_t)(r6 & 0x3FU);
    g_dac[off + 1U] = (uint8_t)(g6 & 0x3FU);
    g_dac[off + 2U] = (uint8_t)(b6 & 0x3FU);
}

WASM_EXPORT uint32_t vgamini_dac_get_entry_rgb6(uint8_t index) {
    uint32_t off = (uint32_t)index * 3U;
    return (((uint32_t)g_dac[off]) << 16U)
        | (((uint32_t)g_dac[off + 1U]) << 8U)
        | (uint32_t)g_dac[off + 2U];
}

WASM_EXPORT uint32_t vgamini_dac_get_entry_rgb888(uint8_t index) {
    uint32_t off = (uint32_t)index * 3U;
    return vgamini_dac_rgb6_to_rgb888(g_dac[off], g_dac[off + 1U], g_dac[off + 2U]);
}

/* ---- Text mode (80x25) cell address & attribute helpers ---- */

WASM_EXPORT uint32_t vgamini_text_cell_offset(uint32_t col, uint32_t row, uint32_t cols) {
    uint32_t stride_cols = (cols == 0U) ? 80U : cols;
    return (row * stride_cols + col) * 2U;
}

WASM_EXPORT uint32_t vgamini_text_cell_vga_addr(
    uint32_t col,
    uint32_t row,
    uint32_t cols,
    uint32_t base_addr
) {
    uint32_t base = (base_addr == 0U) ? MEM_VGA_TEXT_BASE : base_addr;
    return base + vgamini_text_cell_offset(col, row, cols);
}

WASM_EXPORT uint32_t vgamini_text_attr_pack(
    uint8_t fg,
    uint8_t bg,
    uint8_t bright,
    uint8_t blink
) {
    uint8_t attr = (uint8_t)((fg & 0x07U)
        | (bright ? 0x08U : 0x00U)
        | ((bg & 0x07U) << 4U)
        | (blink ? 0x80U : 0x00U));
    return (uint32_t)attr;
}

WASM_EXPORT uint32_t vgamini_text_attr_fg(uint8_t attr) {
    return (uint32_t)(attr & 0x0FU);
}

WASM_EXPORT uint32_t vgamini_text_attr_fg_base(uint8_t attr) {
    return (uint32_t)(attr & 0x07U);
}

WASM_EXPORT uint32_t vgamini_text_attr_bg(uint8_t attr) {
    return (uint32_t)((attr >> 4U) & 0x07U);
}

WASM_EXPORT uint32_t vgamini_text_attr_bright(uint8_t attr) {
    return (uint32_t)((attr >> 3U) & 0x01U);
}

WASM_EXPORT uint32_t vgamini_text_attr_blink(uint8_t attr) {
    return (uint32_t)((attr >> 7U) & 0x01U);
}

WASM_EXPORT uint32_t vgamini_text_cell_pack(uint8_t ch, uint8_t attr) {
    return (((uint32_t)attr) << 8U) | (uint32_t)ch;
}

WASM_EXPORT uint32_t vgamini_text_cell_char(uint32_t cell) {
    return cell & 0xFFU;
}

WASM_EXPORT uint32_t vgamini_text_cell_attr(uint32_t cell) {
    return (cell >> 8U) & 0xFFU;
}

/* ---- cmdcnst.h opcode helper & standard mode register presets ---- */

WASM_EXPORT uint32_t vgamini_cmd_major(uint32_t cmd) {
    return cmd & 0xF0U;
}

WASM_EXPORT uint32_t vgamini_cmd_is_valid(uint32_t cmd) {
    uint32_t maj = cmd & 0xF0U;
    return (maj == CMD_EOD || maj == CMD_INOUT || maj == CMD_METAOUT || maj == CMD_NCMD) ? 1U : 0U;
}

/*
 * Program representative VGA register presets from NT 5.1 vgadata.c:
 *   0x03: 80x25 text (720x400, 9x16 cell)
 *   0x12: 640x480x4bpp graphics
 *   0x13: 320x200x8bpp Chain-4 linear graphics
 *   0x13X (0x113): Mode X 320x240x8bpp (uses vgadata.c ModeX240 CRTC values)
 */
WASM_EXPORT uint32_t vgamini_apply_mode_preset(uint32_t preset) {
    vgamini_reset_regs();
    g_seq[IND_SYNC_RESET] = 0x03U;
    g_gc[IND_BIT_MASK] = 0xFFU;
    g_attr[0x14U] = 0x00U;

    if (preset == 0x03U) {
        g_misc_out = 0x67U;
        g_seq[IND_SEQ_CLOCK_MODE] = 0x00U; /* 9-dot char */
        g_seq[IND_MAP_MASK] = 0x03U;
        g_seq[IND_MEMORY_MODE] = 0x02U;    /* MEMORY_MODE_TEXT_DEFAULT */
        g_crtc[IND_CRTC_HT] = 0x5FU;
        g_crtc[IND_CRTC_HDE] = 0x4FU;      /* 80 chars -> 720 px */
        g_crtc[IND_CRTC_VT] = 0xBFU;
        g_crtc[IND_CRTC_OVERFLOW] = 0x1FU;
        g_crtc[IND_CRTC_MAX_SCAN] = 0x4FU; /* 16 scanlines/char */
        g_crtc[IND_CURSOR_START] = 0x0DU;
        g_crtc[IND_CURSOR_END] = 0x0EU;
        g_crtc[IND_CRTC_VDE] = 0x8FU;      /* 400 scanlines */
        g_crtc[IND_CRTC_OFFSET] = 0x28U;
        g_gc[IND_GRAPH_MODE] = 0x10U;
        g_gc[IND_GRAPH_MISC] = 0x0EU;      /* B8000 text */
        return 1U;
    }

    if (preset == 0x12U) {
        g_misc_out = 0xE3U;
        g_seq[IND_SEQ_CLOCK_MODE] = 0x01U; /* 8-dot char */
        g_seq[IND_MAP_MASK] = 0x0FU;
        g_seq[IND_MEMORY_MODE] = 0x02U;
        g_crtc[IND_CRTC_HT] = 0x5FU;
        g_crtc[IND_CRTC_HDE] = 0x4FU;      /* 80 * 8 = 640 */
        g_crtc[IND_CRTC_VT] = 0x0BU;
        g_crtc[IND_CRTC_OVERFLOW] = 0x3EU;
        g_crtc[IND_CRTC_MAX_SCAN] = 0x40U;
        g_crtc[IND_CRTC_VDE] = 0xDFU;      /* 480 scanlines */
        g_crtc[IND_CRTC_OFFSET] = 0x28U;
        g_gc[IND_GRAPH_MISC] = 0x05U;      /* A0000 64K graphics */
        return 1U;
    }

    if (preset == 0x13U) {
        g_misc_out = 0x63U;
        g_seq[IND_SEQ_CLOCK_MODE] = 0x01U; /* 8-dot */
        g_seq[IND_MAP_MASK] = 0x0FU;
        g_seq[IND_MEMORY_MODE] = 0x0EU;    /* Chain-4 enabled */
        g_crtc[IND_CRTC_HT] = 0x5FU;
        g_crtc[IND_CRTC_HDE] = 0x4FU;      /* 80 * 4 = 320 */
        g_crtc[IND_CRTC_VT] = 0xBFU;
        g_crtc[IND_CRTC_OVERFLOW] = 0x1FU;
        g_crtc[IND_CRTC_MAX_SCAN] = 0x41U; /* double-scan */
        g_crtc[IND_CRTC_VDE] = 0x8FU;      /* 400 / 2 = 200 */
        g_crtc[IND_CRTC_OFFSET] = 0x28U;
        g_gc[IND_GRAPH_MODE] = 0x40U;
        g_gc[IND_GRAPH_MISC] = 0x05U;
        return 1U;
    }

    if (preset == 0x113U) {
        /* Exact ModeX240 values from vgadata.c */
        g_misc_out = 0xE3U;
        g_seq[IND_SEQ_CLOCK_MODE] = 0x01U;
        g_seq[IND_MAP_MASK] = 0x0FU;
        g_seq[IND_MEMORY_MODE] = 0x06U;    /* unchained planar */
        g_crtc[IND_CRTC_HT] = 0x5FU;
        g_crtc[IND_CRTC_HDE] = 0x4FU;      /* 80 * 4 = 320 */
        g_crtc[IND_CRTC_VT] = 0x0DU;       /* 0x0d06 */
        g_crtc[IND_CRTC_OVERFLOW] = 0x3EU; /* 0x3e07 */
        g_crtc[IND_CRTC_MAX_SCAN] = 0x41U; /* 0x4109 double-scan */
        g_crtc[0x10U] = 0xEAU;             /* 0xea10 */
        g_crtc[IND_VSYNC_END] = 0xACU;     /* 0xac11 */
        g_crtc[IND_CRTC_VDE] = 0xDFU;      /* 0xdf12 -> 480 / 2 = 240 */
        g_crtc[0x14U] = 0x00U;             /* 0x0014 */
        g_crtc[0x15U] = 0xE7U;             /* 0xe715 */
        g_crtc[0x16U] = 0x06U;             /* 0x0616 */
        g_crtc[0x17U] = 0xE3U;             /* 0xe317 */
        g_gc[IND_GRAPH_MISC] = 0x05U;
        return 1U;
    }

    return 0U;
}
