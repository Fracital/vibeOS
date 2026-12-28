/*
 * Standalone freestanding wasm32 IBM VGA / Bochs VBE DISPI register engine
 * and 80x25 VGA text-mode RGBA32 cell renderer.
 *
 * Specifications and origins:
 *   - IBM Personal System/2 Hardware Interface Technical Reference (1988),
 *     VGA Register Interface:
 *       0x3C0        Attribute Controller index/data flip-flop (write)
 *       0x3C1        Attribute Controller data (read)
 *       0x3C2        Miscellaneous Output (W) / Input Status 0 (R)
 *       0x3C4/0x3C5  Sequencer Controller index/data (0x00..0x04)
 *       0x3C6        DAC PEL Mask
 *       0x3C7        DAC Read Index (W) / DAC State (R: 0x00 read, 0x03 write)
 *       0x3C8        DAC Write Index (RW)
 *       0x3C9        DAC Data RGB triplet auto-increment (6-bit default)
 *       0x3CA        Feature Control (R)
 *       0x3CC        Miscellaneous Output (R)
 *       0x3CE/0x3CF  Graphics Controller index/data (0x00..0x08)
 *       0x3D4/0x3D5  CRTC Controller index/data (color, 0x00..0x18)
 *       0x3B4/0x3B5  CRTC Controller index/data (mono alias when misc bit 0 = 0)
 *       0x3DA/0x3BA  Input Status 1 (R, resets Attribute flip-flop) /
 *                    Feature Control (W)
 *   - Bochs / QEMU VBE Display Interface (DISPI):
 *       0x01CE       VBE DISPI Index (16-bit RW)
 *       0x01CF       VBE DISPI Data  (16-bit RW)
 *       Indices 0x00..0x0A, API IDs 0xB0C0..0xB0C5
 *   - IBM VGA Mode 03h (80x25 text mode, 16-color EGA/VGA default palette,
 *     8x16 glyph cell rendering to little-endian RGBA32 0xAABBGGRR).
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

/* ---- Module constants ---- */

#define VGA_MODULE_VERSION      0x000B0C51u

#define VGA_SEQ_COUNT           5u
#define VGA_CRTC_COUNT          25u
#define VGA_GC_COUNT            9u
#define VGA_ATTR_COUNT          21u
#define VGA_DAC_ENTRIES         256u

#define VGA_TEXT_COLS           80u
#define VGA_TEXT_ROWS           25u
#define VGA_TEXT_CELLS          (VGA_TEXT_COLS * VGA_TEXT_ROWS)
#define VGA_TEXT_VRAM_BYTES     (VGA_TEXT_CELLS * 2u)
#define VGA_FONT_GLYPHS         256u
#define VGA_FONT_MAX_HEIGHT     16u
#define VGA_FONT_BYTES          (VGA_FONT_GLYPHS * VGA_FONT_MAX_HEIGHT)
#define VGA_TEXT_FB_WIDTH       (VGA_TEXT_COLS * 8u)
#define VGA_TEXT_FB_HEIGHT      (VGA_TEXT_ROWS * VGA_FONT_MAX_HEIGHT)
#define VGA_TEXT_FB_PIXELS      (VGA_TEXT_FB_WIDTH * VGA_TEXT_FB_HEIGHT)

/* Standard VGA I/O ports */
#define VGA_PORT_ATTR_IDX_DATA  0x3C0u
#define VGA_PORT_ATTR_READ      0x3C1u
#define VGA_PORT_MISC_W_ST0_R   0x3C2u
#define VGA_PORT_SEQ_IDX        0x3C4u
#define VGA_PORT_SEQ_DATA       0x3C5u
#define VGA_PORT_DAC_MASK       0x3C6u
#define VGA_PORT_DAC_R_STATE    0x3C7u
#define VGA_PORT_DAC_W_IDX      0x3C8u
#define VGA_PORT_DAC_DATA       0x3C9u
#define VGA_PORT_FEAT_R         0x3CAu
#define VGA_PORT_MISC_R         0x3CCu
#define VGA_PORT_GC_IDX         0x3CEu
#define VGA_PORT_GC_DATA        0x3CFu
#define VGA_PORT_CRTC_MONO_IDX  0x3B4u
#define VGA_PORT_CRTC_MONO_DATA 0x3B5u
#define VGA_PORT_ST1_MONO       0x3BAu
#define VGA_PORT_CRTC_COL_IDX   0x3D4u
#define VGA_PORT_CRTC_COL_DATA  0x3D5u
#define VGA_PORT_ST1_COL        0x3DAu

/* Bochs VBE DISPI I/O ports and registers */
#define VBE_PORT_INDEX          0x01CEu
#define VBE_PORT_DATA           0x01CFu

#define VBE_DISPI_ID0           0xB0C0u
#define VBE_DISPI_ID1           0xB0C1u
#define VBE_DISPI_ID2           0xB0C2u
#define VBE_DISPI_ID3           0xB0C3u
#define VBE_DISPI_ID4           0xB0C4u
#define VBE_DISPI_ID5           0xB0C5u

#define VBE_DISPI_INDEX_ID          0u
#define VBE_DISPI_INDEX_XRES        1u
#define VBE_DISPI_INDEX_YRES        2u
#define VBE_DISPI_INDEX_BPP         3u
#define VBE_DISPI_INDEX_ENABLE      4u
#define VBE_DISPI_INDEX_BANK        5u
#define VBE_DISPI_INDEX_VIRT_WIDTH  6u
#define VBE_DISPI_INDEX_VIRT_HEIGHT 7u
#define VBE_DISPI_INDEX_X_OFFSET    8u
#define VBE_DISPI_INDEX_Y_OFFSET    9u
#define VBE_DISPI_INDEX_VIDEO_MEM64 10u
#define VBE_DISPI_REG_COUNT         11u

#define VBE_DISPI_DISABLED          0x0000u
#define VBE_DISPI_ENABLED           0x0001u
#define VBE_DISPI_GETCAPS           0x0002u
#define VBE_DISPI_8BIT_DAC          0x0020u
#define VBE_DISPI_LFB_ENABLED       0x0040u
#define VBE_DISPI_NOCLEARMEM        0x0080u

#define VBE_DISPI_MAX_XRES          2560u
#define VBE_DISPI_MAX_YRES          1600u
#define VBE_DISPI_MAX_BPP           32u
#define VBE_VRAM_64K_BLOCKS         256u /* 16 MiB */

/* ---- Static state (never placed on wasm32 stack) ---- */

static BYTE  s_misc_output;
static BYTE  s_feature_ctrl;
static BYTE  s_st1_toggle;

static BYTE  s_seq_idx;
static BYTE  s_seq[VGA_SEQ_COUNT];

static BYTE  s_crtc_idx;
static BYTE  s_crtc[VGA_CRTC_COUNT];

static BYTE  s_gc_idx;
static BYTE  s_gc[VGA_GC_COUNT];

static BYTE  s_attr_idx;
static BYTE  s_attr_flip_flop;   /* 0 = index write, 1 = data write */
static BYTE  s_attr_pas;         /* bit 5 of last index write */
static BYTE  s_attr[VGA_ATTR_COUNT];

static BYTE  s_dac_mask;
static BYTE  s_dac_state;        /* 0x00 = read mode, 0x03 = write mode */
static BYTE  s_dac_read_idx;
static BYTE  s_dac_write_idx;
static BYTE  s_dac_sub_idx;      /* 0 = R, 1 = G, 2 = B */
static BYTE  s_dac_rgb[VGA_DAC_ENTRIES * 3u];
static DWORD s_dac_rgba32[VGA_DAC_ENTRIES];

static WORD  s_vbe_idx;
static WORD  s_vbe[VBE_DISPI_REG_COUNT];
static DWORD s_vbe_frame_gen;

static DWORD s_io_reads;
static DWORD s_io_writes;
static DWORD s_initialized;

/* Text VRAM, glyph ROM/RAM, and static RGBA32 framebuffer */
static BYTE  s_text_vram[VGA_TEXT_VRAM_BYTES];
static BYTE  s_font_8x16[VGA_FONT_BYTES];
static DWORD s_rgba_fb[VGA_TEXT_FB_PIXELS];

/* Standard IBM VGA/EGA 16-color palette (6-bit RGB values, 0..63) */
static const BYTE k_ega16_dac6[16][3] = {
    {  0,  0,  0 }, /*  0 Black */
    {  0,  0, 42 }, /*  1 Blue */
    {  0, 42,  0 }, /*  2 Green */
    {  0, 42, 42 }, /*  3 Cyan */
    { 42,  0,  0 }, /*  4 Red */
    { 42,  0, 42 }, /*  5 Magenta */
    { 42, 21,  0 }, /*  6 Brown */
    { 42, 42, 42 }, /*  7 Light Gray */
    { 21, 21, 21 }, /*  8 Dark Gray */
    { 21, 21, 63 }, /*  9 Light Blue */
    { 21, 63, 21 }, /* 10 Light Green */
    { 21, 63, 63 }, /* 11 Light Cyan */
    { 63, 21, 21 }, /* 12 Light Red */
    { 63, 21, 63 }, /* 13 Light Magenta */
    { 63, 63, 21 }, /* 14 Yellow */
    { 63, 63, 63 }  /* 15 White */
};

/* Mode 03h default registers */
static const BYTE k_mode03_seq[VGA_SEQ_COUNT] = {
    0x03u, 0x00u, 0x03u, 0x00u, 0x02u
};

static const BYTE k_mode03_crtc[VGA_CRTC_COUNT] = {
    0x5Fu, 0x4Fu, 0x50u, 0x82u, 0x55u, 0x81u, 0xBFu, 0x1Fu,
    0x00u, 0x4Fu, 0x0Du, 0x0Eu, 0x00u, 0x00u, 0x00u, 0x00u,
    0x9Cu, 0x8Eu, 0x8Fu, 0x28u, 0x1Fu, 0x96u, 0xB9u, 0xA3u,
    0xFFu
};

static const BYTE k_mode03_gc[VGA_GC_COUNT] = {
    0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x10u, 0x0Eu, 0x00u,
    0xFFu
};

static const BYTE k_mode03_attr[VGA_ATTR_COUNT] = {
    0x00u, 0x01u, 0x02u, 0x03u, 0x04u, 0x05u, 0x14u, 0x07u,
    0x38u, 0x39u, 0x3Au, 0x3Bu, 0x3Cu, 0x3Du, 0x3Eu, 0x3Fu,
    0x0Cu, 0x00u, 0x0Fu, 0x08u, 0x00u
};

/* Minimal built-in 5x7 upper-case/ASCII-safe fallback patterns for default
 * rendering when host has not uploaded a full Code Page 437 font ROM.
 * Full 8x16 fonts are loaded via vga_font_write() or vga_font_ptr(). */
static const BYTE k_ascii_5x7[95][7] = {
    { 0x00,0x00,0x00,0x00,0x00,0x00,0x00 }, /* 0x20 ' ' */
    { 0x04,0x04,0x04,0x04,0x04,0x00,0x04 }, /* 0x21 '!' */
    { 0x0A,0x0A,0x00,0x00,0x00,0x00,0x00 }, /* 0x22 '"' */
    { 0x0A,0x1F,0x0A,0x0A,0x1F,0x0A,0x00 }, /* 0x23 '#' */
    { 0x04,0x0F,0x14,0x0E,0x05,0x1E,0x04 }, /* 0x24 '$' */
    { 0x19,0x19,0x02,0x04,0x08,0x13,0x13 }, /* 0x25 '%' */
    { 0x08,0x14,0x14,0x08,0x15,0x12,0x0D }, /* 0x26 '&' */
    { 0x04,0x04,0x00,0x00,0x00,0x00,0x00 }, /* 0x27 ''' */
    { 0x02,0x04,0x08,0x08,0x08,0x04,0x02 }, /* 0x28 '(' */
    { 0x08,0x04,0x02,0x02,0x02,0x04,0x08 }, /* 0x29 ')' */
    { 0x00,0x04,0x15,0x0E,0x15,0x04,0x00 }, /* 0x2A '*' */
    { 0x00,0x04,0x04,0x1F,0x04,0x04,0x00 }, /* 0x2B '+' */
    { 0x00,0x00,0x00,0x00,0x04,0x04,0x08 }, /* 0x2C ',' */
    { 0x00,0x00,0x00,0x1F,0x00,0x00,0x00 }, /* 0x2D '-' */
    { 0x00,0x00,0x00,0x00,0x00,0x0C,0x0C }, /* 0x2E '.' */
    { 0x01,0x01,0x02,0x04,0x08,0x10,0x10 }, /* 0x2F '/' */
    { 0x0E,0x11,0x13,0x15,0x19,0x11,0x0E }, /* 0x30 '0' */
    { 0x04,0x0C,0x04,0x04,0x04,0x04,0x0E }, /* 0x31 '1' */
    { 0x0E,0x11,0x01,0x06,0x08,0x10,0x1F }, /* 0x32 '2' */
    { 0x1F,0x02,0x04,0x02,0x01,0x11,0x0E }, /* 0x33 '3' */
    { 0x02,0x06,0x0A,0x12,0x1F,0x02,0x02 }, /* 0x34 '4' */
    { 0x1F,0x10,0x1E,0x01,0x01,0x11,0x0E }, /* 0x35 '5' */
    { 0x06,0x08,0x10,0x1E,0x11,0x11,0x0E }, /* 0x36 '6' */
    { 0x1F,0x01,0x02,0x04,0x08,0x08,0x08 }, /* 0x37 '7' */
    { 0x0E,0x11,0x11,0x0E,0x11,0x11,0x0E }, /* 0x38 '8' */
    { 0x0E,0x11,0x11,0x0F,0x01,0x02,0x0C }, /* 0x39 '9' */
    { 0x00,0x0C,0x0C,0x00,0x0C,0x0C,0x00 }, /* 0x3A ':' */
    { 0x00,0x0C,0x0C,0x00,0x0C,0x04,0x08 }, /* 0x3B ';' */
    { 0x02,0x04,0x08,0x10,0x08,0x04,0x02 }, /* 0x3C '<' */
    { 0x00,0x00,0x1F,0x00,0x1F,0x00,0x00 }, /* 0x3D '=' */
    { 0x08,0x04,0x02,0x01,0x02,0x04,0x08 }, /* 0x3E '>' */
    { 0x0E,0x11,0x01,0x02,0x04,0x00,0x04 }, /* 0x3F '?' */
    { 0x0E,0x11,0x17,0x15,0x17,0x10,0x0E }, /* 0x40 '@' */
    { 0x0E,0x11,0x11,0x1F,0x11,0x11,0x11 }, /* 0x41 'A' */
    { 0x1E,0x11,0x11,0x1E,0x11,0x11,0x1E }, /* 0x42 'B' */
    { 0x0E,0x11,0x10,0x10,0x10,0x11,0x0E }, /* 0x43 'C' */
    { 0x1C,0x12,0x11,0x11,0x11,0x12,0x1C }, /* 0x44 'D' */
    { 0x1F,0x10,0x10,0x1E,0x10,0x10,0x1F }, /* 0x45 'E' */
    { 0x1F,0x10,0x10,0x1E,0x10,0x10,0x10 }, /* 0x46 'F' */
    { 0x0E,0x11,0x10,0x17,0x11,0x11,0x0F }, /* 0x47 'G' */
    { 0x11,0x11,0x11,0x1F,0x11,0x11,0x11 }, /* 0x48 'H' */
    { 0x0E,0x04,0x04,0x04,0x04,0x04,0x0E }, /* 0x49 'I' */
    { 0x07,0x02,0x02,0x02,0x02,0x12,0x0C }, /* 0x4A 'J' */
    { 0x11,0x12,0x14,0x18,0x14,0x12,0x11 }, /* 0x4B 'K' */
    { 0x10,0x10,0x10,0x10,0x10,0x10,0x1F }, /* 0x4C 'L' */
    { 0x11,0x1B,0x15,0x15,0x11,0x11,0x11 }, /* 0x4D 'M' */
    { 0x11,0x19,0x15,0x13,0x11,0x11,0x11 }, /* 0x4E 'N' */
    { 0x0E,0x11,0x11,0x11,0x11,0x11,0x0E }, /* 0x4F 'O' */
    { 0x1E,0x11,0x11,0x1E,0x10,0x10,0x10 }, /* 0x50 'P' */
    { 0x0E,0x11,0x11,0x11,0x15,0x12,0x0D }, /* 0x51 'Q' */
    { 0x1E,0x11,0x11,0x1E,0x14,0x12,0x11 }, /* 0x52 'R' */
    { 0x0F,0x10,0x10,0x0E,0x01,0x01,0x1E }, /* 0x53 'S' */
    { 0x1F,0x04,0x04,0x04,0x04,0x04,0x04 }, /* 0x54 'T' */
    { 0x11,0x11,0x11,0x11,0x11,0x11,0x0E }, /* 0x55 'U' */
    { 0x11,0x11,0x11,0x11,0x11,0x0A,0x04 }, /* 0x56 'V' */
    { 0x11,0x11,0x11,0x15,0x15,0x1B,0x11 }, /* 0x57 'W' */
    { 0x11,0x11,0x0A,0x04,0x0A,0x11,0x11 }, /* 0x58 'X' */
    { 0x11,0x11,0x0A,0x04,0x04,0x04,0x04 }, /* 0x59 'Y' */
    { 0x1F,0x01,0x02,0x04,0x08,0x10,0x1F }, /* 0x5A 'Z' */
    { 0x0E,0x08,0x08,0x08,0x08,0x08,0x0E }, /* 0x5B '[' */
    { 0x10,0x10,0x08,0x04,0x02,0x01,0x01 }, /* 0x5C '\' */
    { 0x0E,0x02,0x02,0x02,0x02,0x02,0x0E }, /* 0x5D ']' */
    { 0x04,0x0A,0x11,0x00,0x00,0x00,0x00 }, /* 0x5E '^' */
    { 0x00,0x00,0x00,0x00,0x00,0x00,0x1F }, /* 0x5F '_' */
    { 0x08,0x04,0x00,0x00,0x00,0x00,0x00 }, /* 0x60 '`' */
    { 0x00,0x00,0x0E,0x01,0x0F,0x11,0x0F }, /* 0x61 'a' */
    { 0x10,0x10,0x1E,0x11,0x11,0x11,0x1E }, /* 0x62 'b' */
    { 0x00,0x00,0x0E,0x10,0x10,0x11,0x0E }, /* 0x63 'c' */
    { 0x01,0x01,0x0F,0x11,0x11,0x11,0x0F }, /* 0x64 'd' */
    { 0x00,0x00,0x0E,0x11,0x1F,0x10,0x0E }, /* 0x65 'e' */
    { 0x06,0x09,0x08,0x1C,0x08,0x08,0x08 }, /* 0x66 'f' */
    { 0x00,0x00,0x0F,0x11,0x0F,0x01,0x0E }, /* 0x67 'g' */
    { 0x10,0x10,0x16,0x19,0x11,0x11,0x11 }, /* 0x68 'h' */
    { 0x04,0x00,0x0C,0x04,0x04,0x04,0x0E }, /* 0x69 'i' */
    { 0x02,0x00,0x06,0x02,0x02,0x12,0x0C }, /* 0x6A 'j' */
    { 0x10,0x10,0x12,0x14,0x18,0x14,0x12 }, /* 0x6B 'k' */
    { 0x0C,0x04,0x04,0x04,0x04,0x04,0x0E }, /* 0x6C 'l' */
    { 0x00,0x00,0x1A,0x15,0x15,0x11,0x11 }, /* 0x6D 'm' */
    { 0x00,0x00,0x16,0x19,0x11,0x11,0x11 }, /* 0x6E 'n' */
    { 0x00,0x00,0x0E,0x11,0x11,0x11,0x0E }, /* 0x6F 'o' */
    { 0x00,0x00,0x1E,0x11,0x1E,0x10,0x10 }, /* 0x70 'p' */
    { 0x00,0x00,0x0F,0x11,0x0F,0x01,0x01 }, /* 0x71 'q' */
    { 0x00,0x00,0x16,0x19,0x10,0x10,0x10 }, /* 0x72 'r' */
    { 0x00,0x00,0x0E,0x10,0x0E,0x01,0x1E }, /* 0x73 's' */
    { 0x08,0x08,0x1C,0x08,0x08,0x09,0x06 }, /* 0x74 't' */
    { 0x00,0x00,0x11,0x11,0x11,0x13,0x0D }, /* 0x75 'u' */
    { 0x00,0x00,0x11,0x11,0x11,0x0A,0x04 }, /* 0x76 'v' */
    { 0x00,0x00,0x11,0x11,0x15,0x15,0x0A }, /* 0x77 'w' */
    { 0x00,0x00,0x11,0x0A,0x04,0x0A,0x11 }, /* 0x78 'x' */
    { 0x00,0x00,0x11,0x11,0x0F,0x01,0x0E }, /* 0x79 'y' */
    { 0x00,0x00,0x1F,0x02,0x04,0x08,0x1F }, /* 0x7A 'z' */
    { 0x02,0x04,0x04,0x08,0x04,0x04,0x02 }, /* 0x7B '{' */
    { 0x04,0x04,0x04,0x04,0x04,0x04,0x04 }, /* 0x7C '|' */
    { 0x08,0x04,0x04,0x02,0x04,0x04,0x08 }, /* 0x7D '}' */
    { 0x00,0x08,0x15,0x02,0x00,0x00,0x00 }  /* 0x7E '~' */
};

/* ---- Freestanding memory helpers (volatile prevents clang builtin folding) ---- */

INTERNAL void zero_bytes(BYTE *dst, DWORD count) {
    volatile BYTE *p = (volatile BYTE *)dst;
    for (DWORD i = 0u; i < count; i++) {
        p[i] = 0u;
    }
}

INTERNAL void zero_dwords(DWORD *dst, DWORD count) {
    volatile DWORD *p = (volatile DWORD *)dst;
    for (DWORD i = 0u; i < count; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(BYTE *dst, const BYTE *src, DWORD count) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    for (DWORD i = 0u; i < count; i++) {
        d[i] = s[i];
    }
}

/* ---- DAC helpers ---- */

INTERNAL DWORD dac_channel_to_8bit(BYTE raw) {
    if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_8BIT_DAC) != 0u) {
        return (DWORD)raw;
    }
    DWORD v = (DWORD)(raw & 0x3Fu);
    return (v << 2) | (v >> 4);
}

INTERNAL void dac_recompute_entry(BYTE idx) {
    DWORD off = (DWORD)idx * 3u;
    DWORD r = dac_channel_to_8bit(s_dac_rgb[off + 0u]);
    DWORD g = dac_channel_to_8bit(s_dac_rgb[off + 1u]);
    DWORD b = dac_channel_to_8bit(s_dac_rgb[off + 2u]);
    /* Little-endian RGBA32: byte0=R, byte1=G, byte2=B, byte3=A */
    s_dac_rgba32[idx] = 0xFF000000u | (b << 16) | (g << 8) | r;
}

INTERNAL void dac_recompute_all(void) {
    for (DWORD i = 0u; i < VGA_DAC_ENTRIES; i++) {
        dac_recompute_entry((BYTE)i);
    }
}

INTERNAL void init_default_dac(void) {
    zero_bytes(s_dac_rgb, VGA_DAC_ENTRIES * 3u);
    /* Entries 0..15: standard 16-color EGA/VGA palette */
    for (DWORD i = 0u; i < 16u; i++) {
        s_dac_rgb[i * 3u + 0u] = k_ega16_dac6[i][0];
        s_dac_rgb[i * 3u + 1u] = k_ega16_dac6[i][1];
        s_dac_rgb[i * 3u + 2u] = k_ega16_dac6[i][2];
    }
    /* Entries 16..31: standard VGA 16-step grayscale ramp */
    for (DWORD i = 0u; i < 16u; i++) {
        BYTE g = (BYTE)((i * 63u) / 15u);
        DWORD idx = 16u + i;
        s_dac_rgb[idx * 3u + 0u] = g;
        s_dac_rgb[idx * 3u + 1u] = g;
        s_dac_rgb[idx * 3u + 2u] = g;
    }
    /* Entries 32..247: 6x6x6 color cube (matches common VGA mode 13h default) */
    for (DWORD r = 0u; r < 6u; r++) {
        for (DWORD g = 0u; g < 6u; g++) {
            for (DWORD b = 0u; b < 6u; b++) {
                DWORD idx = 32u + (r * 36u) + (g * 6u) + b;
                s_dac_rgb[idx * 3u + 0u] = (BYTE)((r * 63u) / 5u);
                s_dac_rgb[idx * 3u + 1u] = (BYTE)((g * 63u) / 5u);
                s_dac_rgb[idx * 3u + 2u] = (BYTE)((b * 63u) / 5u);
            }
        }
    }
    /* Map the standard Mode 03h Attribute Controller palette indices
     * (0x00..0x05, 0x14, 0x07, 0x38..0x3F) to their matching EGA16 colors
     * so both direct DAC 0..15 and Attribute-indexed 16-color text work. */
    for (DWORD i = 0u; i < 16u; i++) {
        DWORD dac_idx = (DWORD)k_mode03_attr[i];
        s_dac_rgb[dac_idx * 3u + 0u] = k_ega16_dac6[i][0];
        s_dac_rgb[dac_idx * 3u + 1u] = k_ega16_dac6[i][1];
        s_dac_rgb[dac_idx * 3u + 2u] = k_ega16_dac6[i][2];
    }
    dac_recompute_all();
}

INTERNAL void init_default_font(void) {
    zero_bytes(s_font_8x16, VGA_FONT_BYTES);
    for (DWORD ch = 0x20u; ch <= 0x7Eu; ch++) {
        DWORD glyph_off = ch * VGA_FONT_MAX_HEIGHT;
        DWORD src_idx = ch - 0x20u;
        for (DWORD row = 0u; row < 7u; row++) {
            BYTE bits5 = k_ascii_5x7[src_idx][row];
            s_font_8x16[glyph_off + 4u + row] = (BYTE)((bits5 & 0x1Fu) << 1);
        }
    }
    /* Common block/shade glyphs used in BIOS/DOS text screens */
    for (DWORD row = 0u; row < 16u; row++) {
        s_font_8x16[0xDBu * 16u + row] = 0xFFu;                 /* full block */
        s_font_8x16[0xDCu * 16u + row] = (row >= 8u) ? 0xFFu : 0x00u; /* lower half */
        s_font_8x16[0xDFu * 16u + row] = (row < 8u) ? 0xFFu : 0x00u;  /* upper half */
        s_font_8x16[0xB0u * 16u + row] = (row & 1u) ? 0x22u : 0x88u;  /* light shade */
        s_font_8x16[0xB1u * 16u + row] = (row & 1u) ? 0x55u : 0xAAu;  /* med shade */
        s_font_8x16[0xB2u * 16u + row] = (row & 1u) ? 0xDDu : 0x77u;  /* dark shade */
    }
}

INTERNAL BYTE is_color_mode(void) {
    return (BYTE)(s_misc_output & 0x01u);
}

/* ---- Reset and lifecycle ---- */

WASM_EXPORT DWORD vga_module_version(void) {
    return VGA_MODULE_VERSION;
}

WASM_EXPORT void vga_reset(void) {
    s_misc_output = 0x67u; /* Color emulation, RAM enable, 25 MHz clock, 400 lines */
    s_feature_ctrl = 0x00u;
    s_st1_toggle = 0u;

    s_seq_idx = 0u;
    copy_bytes(s_seq, k_mode03_seq, VGA_SEQ_COUNT);

    s_crtc_idx = 0u;
    copy_bytes(s_crtc, k_mode03_crtc, VGA_CRTC_COUNT);

    s_gc_idx = 0u;
    copy_bytes(s_gc, k_mode03_gc, VGA_GC_COUNT);

    s_attr_idx = 0u;
    s_attr_flip_flop = 0u;
    s_attr_pas = 0x20u;
    copy_bytes(s_attr, k_mode03_attr, VGA_ATTR_COUNT);

    s_dac_mask = 0xFFu;
    s_dac_state = 0x00u;
    s_dac_read_idx = 0u;
    s_dac_write_idx = 0u;
    s_dac_sub_idx = 0u;

    s_vbe_idx = 0u;
    for (DWORD i = 0u; i < VBE_DISPI_REG_COUNT; i++) {
        s_vbe[i] = 0u;
    }
    s_vbe[VBE_DISPI_INDEX_ID] = VBE_DISPI_ID5;
    s_vbe[VBE_DISPI_INDEX_XRES] = 640u;
    s_vbe[VBE_DISPI_INDEX_YRES] = 400u;
    s_vbe[VBE_DISPI_INDEX_BPP] = 8u;
    s_vbe[VBE_DISPI_INDEX_ENABLE] = VBE_DISPI_DISABLED;
    s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH] = 640u;
    s_vbe[VBE_DISPI_INDEX_VIRT_HEIGHT] = 400u;
    s_vbe[VBE_DISPI_INDEX_VIDEO_MEM64] = VBE_VRAM_64K_BLOCKS;
    s_vbe_frame_gen = 0u;

    s_io_reads = 0u;
    s_io_writes = 0u;

    init_default_dac();
    init_default_font();

    /* Initialize text VRAM to blank spaces with light gray on black (0x07). */
    for (DWORD i = 0u; i < VGA_TEXT_CELLS; i++) {
        s_text_vram[i * 2u + 0u] = 0x20u;
        s_text_vram[i * 2u + 1u] = 0x07u;
    }
    zero_dwords(s_rgba_fb, VGA_TEXT_FB_PIXELS);
    s_initialized = 1u;
}

INTERNAL void ensure_init(void) {
    if (s_initialized == 0u) {
        vga_reset();
    }
}

/* ---- Register group accessors ---- */

WASM_EXPORT void vga_seq_write(BYTE idx, BYTE val) {
    ensure_init();
    if (idx < VGA_SEQ_COUNT) {
        s_seq[idx] = val;
    }
}

WASM_EXPORT BYTE vga_seq_read(BYTE idx) {
    ensure_init();
    if (idx < VGA_SEQ_COUNT) {
        return s_seq[idx];
    }
    return 0xFFu;
}

WASM_EXPORT void vga_crtc_write(BYTE idx, BYTE val) {
    ensure_init();
    if (idx >= VGA_CRTC_COUNT) {
        return;
    }
    /* CRTC[0x11] bit 7 write-protects CRTC[0x00..0x07], except bit 4 of CRTC[0x07]. */
    if ((s_crtc[0x11u] & 0x80u) != 0u && idx <= 0x07u) {
        if (idx == 0x07u) {
            s_crtc[0x07u] = (BYTE)((s_crtc[0x07u] & 0xEFu) | (val & 0x10u));
        }
        return;
    }
    s_crtc[idx] = val;
}

WASM_EXPORT BYTE vga_crtc_read(BYTE idx) {
    ensure_init();
    if (idx < VGA_CRTC_COUNT) {
        return s_crtc[idx];
    }
    return 0xFFu;
}

WASM_EXPORT void vga_gc_write(BYTE idx, BYTE val) {
    ensure_init();
    if (idx < VGA_GC_COUNT) {
        s_gc[idx] = val;
    }
}

WASM_EXPORT BYTE vga_gc_read(BYTE idx) {
    ensure_init();
    if (idx < VGA_GC_COUNT) {
        return s_gc[idx];
    }
    return 0xFFu;
}

WASM_EXPORT void vga_attr_write(BYTE idx, BYTE val) {
    ensure_init();
    if (idx < VGA_ATTR_COUNT) {
        /* Palette entries 0..15 hold 6-bit values. */
        s_attr[idx] = (idx < 16u) ? (BYTE)(val & 0x3Fu) : val;
    }
}

WASM_EXPORT BYTE vga_attr_read(BYTE idx) {
    ensure_init();
    if (idx < VGA_ATTR_COUNT) {
        return s_attr[idx];
    }
    return 0xFFu;
}

WASM_EXPORT BYTE vga_attr_flip_flop_state(void) {
    ensure_init();
    return s_attr_flip_flop;
}

WASM_EXPORT BYTE vga_attr_reset_flip_flop(void) {
    ensure_init();
    s_attr_flip_flop = 0u;
    /* Alternate vertical retrace / display-enable status bits for polling guests. */
    s_st1_toggle ^= 1u;
    return s_st1_toggle ? 0x09u : 0x00u;
}

/* ---- DAC palette helpers ---- */

WASM_EXPORT void vga_dac_set_mask(BYTE mask) {
    ensure_init();
    s_dac_mask = mask;
}

WASM_EXPORT BYTE vga_dac_get_mask(void) {
    ensure_init();
    return s_dac_mask;
}

WASM_EXPORT void vga_dac_set_entry(BYTE idx, BYTE r, BYTE g, BYTE b) {
    ensure_init();
    DWORD off = (DWORD)idx * 3u;
    if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_8BIT_DAC) != 0u) {
        s_dac_rgb[off + 0u] = r;
        s_dac_rgb[off + 1u] = g;
        s_dac_rgb[off + 2u] = b;
    } else {
        s_dac_rgb[off + 0u] = (BYTE)(r & 0x3Fu);
        s_dac_rgb[off + 1u] = (BYTE)(g & 0x3Fu);
        s_dac_rgb[off + 2u] = (BYTE)(b & 0x3Fu);
    }
    dac_recompute_entry(idx);
}

WASM_EXPORT DWORD vga_dac_get_rgba32(BYTE idx) {
    ensure_init();
    return s_dac_rgba32[idx & s_dac_mask];
}

WASM_EXPORT BYTE vga_dac_get_raw(BYTE idx, BYTE channel) {
    ensure_init();
    if (channel >= 3u) {
        return 0u;
    }
    return s_dac_rgb[(DWORD)idx * 3u + (DWORD)channel];
}

WASM_EXPORT DWORD vga_dac_rgba_ptr(void) {
    ensure_init();
    return (DWORD)(uintptr_t)s_dac_rgba32;
}

/* ---- Bochs VBE DISPI helpers ---- */

INTERNAL WORD vbe_read_reg(WORD idx) {
    switch (idx) {
        case VBE_DISPI_INDEX_ID:
            return s_vbe[VBE_DISPI_INDEX_ID];
        case VBE_DISPI_INDEX_XRES:
            if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_GETCAPS) != 0u) {
                return VBE_DISPI_MAX_XRES;
            }
            return s_vbe[VBE_DISPI_INDEX_XRES];
        case VBE_DISPI_INDEX_YRES:
            if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_GETCAPS) != 0u) {
                return VBE_DISPI_MAX_YRES;
            }
            return s_vbe[VBE_DISPI_INDEX_YRES];
        case VBE_DISPI_INDEX_BPP:
            if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_GETCAPS) != 0u) {
                return VBE_DISPI_MAX_BPP;
            }
            return s_vbe[VBE_DISPI_INDEX_BPP];
        case VBE_DISPI_INDEX_ENABLE:
            return s_vbe[VBE_DISPI_INDEX_ENABLE];
        case VBE_DISPI_INDEX_BANK:
            return s_vbe[VBE_DISPI_INDEX_BANK];
        case VBE_DISPI_INDEX_VIRT_WIDTH:
            return s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH];
        case VBE_DISPI_INDEX_VIRT_HEIGHT:
            return s_vbe[VBE_DISPI_INDEX_VIRT_HEIGHT];
        case VBE_DISPI_INDEX_X_OFFSET:
            return s_vbe[VBE_DISPI_INDEX_X_OFFSET];
        case VBE_DISPI_INDEX_Y_OFFSET:
            return s_vbe[VBE_DISPI_INDEX_Y_OFFSET];
        case VBE_DISPI_INDEX_VIDEO_MEM64:
            return VBE_VRAM_64K_BLOCKS;
        default:
            return 0u;
    }
}

INTERNAL void vbe_write_reg(WORD idx, WORD val) {
    switch (idx) {
        case VBE_DISPI_INDEX_ID:
            if (val >= VBE_DISPI_ID0 && val <= VBE_DISPI_ID5) {
                s_vbe[VBE_DISPI_INDEX_ID] = val;
            }
            break;
        case VBE_DISPI_INDEX_XRES: {
            WORD x = val & 0xFFF8u;
            if (x >= 8u && x <= VBE_DISPI_MAX_XRES) {
                s_vbe[VBE_DISPI_INDEX_XRES] = x;
                if (s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH] < x) {
                    s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH] = x;
                }
            }
            break;
        }
        case VBE_DISPI_INDEX_YRES:
            if (val >= 1u && val <= VBE_DISPI_MAX_YRES) {
                s_vbe[VBE_DISPI_INDEX_YRES] = val;
                if (s_vbe[VBE_DISPI_INDEX_VIRT_HEIGHT] < val) {
                    s_vbe[VBE_DISPI_INDEX_VIRT_HEIGHT] = val;
                }
            }
            break;
        case VBE_DISPI_INDEX_BPP:
            if (val == 4u || val == 8u || val == 15u || val == 16u ||
                val == 24u || val == 32u) {
                s_vbe[VBE_DISPI_INDEX_BPP] = val;
            }
            break;
        case VBE_DISPI_INDEX_ENABLE: {
            WORD prev_dac8 = s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_8BIT_DAC;
            WORD allowed = VBE_DISPI_ENABLED | VBE_DISPI_GETCAPS |
                           VBE_DISPI_8BIT_DAC | VBE_DISPI_LFB_ENABLED |
                           VBE_DISPI_NOCLEARMEM;
            s_vbe[VBE_DISPI_INDEX_ENABLE] = val & allowed;
            if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_ENABLED) != 0u) {
                s_vbe_frame_gen++;
            }
            if ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_8BIT_DAC) != prev_dac8) {
                dac_recompute_all();
            }
            break;
        }
        case VBE_DISPI_INDEX_BANK:
            if (val < VBE_VRAM_64K_BLOCKS) {
                s_vbe[VBE_DISPI_INDEX_BANK] = val;
            }
            break;
        case VBE_DISPI_INDEX_VIRT_WIDTH:
            if (val >= s_vbe[VBE_DISPI_INDEX_XRES] && val <= 4096u) {
                s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH] = val;
            }
            break;
        case VBE_DISPI_INDEX_VIRT_HEIGHT:
            if (val >= s_vbe[VBE_DISPI_INDEX_YRES] && val <= 4096u) {
                s_vbe[VBE_DISPI_INDEX_VIRT_HEIGHT] = val;
            }
            break;
        case VBE_DISPI_INDEX_X_OFFSET:
            if (val < s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH]) {
                s_vbe[VBE_DISPI_INDEX_X_OFFSET] = val;
            }
            break;
        case VBE_DISPI_INDEX_Y_OFFSET:
            if (val < s_vbe[VBE_DISPI_INDEX_VIRT_HEIGHT]) {
                s_vbe[VBE_DISPI_INDEX_Y_OFFSET] = val;
            }
            break;
        default:
            break;
    }
}

WASM_EXPORT void vbe_write(WORD idx, WORD val) {
    ensure_init();
    vbe_write_reg(idx, val);
}

WASM_EXPORT WORD vbe_read(WORD idx) {
    ensure_init();
    return vbe_read_reg(idx);
}

WASM_EXPORT DWORD vbe_is_enabled(void) {
    ensure_init();
    return (s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_ENABLED) ? 1u : 0u;
}

WASM_EXPORT DWORD vbe_lfb_pitch(void) {
    ensure_init();
    DWORD bytes_per_px = ((DWORD)s_vbe[VBE_DISPI_INDEX_BPP] + 7u) >> 3;
    return (DWORD)s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH] * bytes_per_px;
}

WASM_EXPORT DWORD vbe_lfb_byte_offset(void) {
    ensure_init();
    DWORD bytes_per_px = ((DWORD)s_vbe[VBE_DISPI_INDEX_BPP] + 7u) >> 3;
    DWORD pitch = (DWORD)s_vbe[VBE_DISPI_INDEX_VIRT_WIDTH] * bytes_per_px;
    return ((DWORD)s_vbe[VBE_DISPI_INDEX_Y_OFFSET] * pitch) +
           ((DWORD)s_vbe[VBE_DISPI_INDEX_X_OFFSET] * bytes_per_px);
}

WASM_EXPORT DWORD vbe_frame_gen(void) {
    ensure_init();
    return s_vbe_frame_gen;
}

/* ---- Standard x86 port I/O dispatch ---- */

WASM_EXPORT void vga_io_write8(DWORD port, BYTE val) {
    ensure_init();
    s_io_writes++;

    switch (port) {
        case VGA_PORT_ATTR_IDX_DATA:
            if (s_attr_flip_flop == 0u) {
                s_attr_idx = (BYTE)(val & 0x1Fu);
                s_attr_pas = (BYTE)(val & 0x20u);
                s_attr_flip_flop = 1u;
            } else {
                vga_attr_write(s_attr_idx, val);
                s_attr_flip_flop = 0u;
            }
            break;

        case VGA_PORT_MISC_W_ST0_R:
            s_misc_output = val;
            break;

        case VGA_PORT_SEQ_IDX:
            s_seq_idx = (BYTE)(val & 0x07u);
            break;

        case VGA_PORT_SEQ_DATA:
            vga_seq_write(s_seq_idx, val);
            break;

        case VGA_PORT_DAC_MASK:
            s_dac_mask = val;
            break;

        case VGA_PORT_DAC_R_STATE:
            s_dac_read_idx = val;
            s_dac_sub_idx = 0u;
            s_dac_state = 0x00u; /* Read mode */
            break;

        case VGA_PORT_DAC_W_IDX:
            s_dac_write_idx = val;
            s_dac_sub_idx = 0u;
            s_dac_state = 0x03u; /* Write mode */
            break;

        case VGA_PORT_DAC_DATA: {
            BYTE v = ((s_vbe[VBE_DISPI_INDEX_ENABLE] & VBE_DISPI_8BIT_DAC) != 0u)
                         ? val
                         : (BYTE)(val & 0x3Fu);
            DWORD off = (DWORD)s_dac_write_idx * 3u + (DWORD)s_dac_sub_idx;
            s_dac_rgb[off] = v;
            s_dac_sub_idx++;
            if (s_dac_sub_idx >= 3u) {
                dac_recompute_entry(s_dac_write_idx);
                s_dac_sub_idx = 0u;
                s_dac_write_idx = (BYTE)(s_dac_write_idx + 1u);
            }
            break;
        }

        case VGA_PORT_GC_IDX:
            s_gc_idx = (BYTE)(val & 0x0Fu);
            break;

        case VGA_PORT_GC_DATA:
            vga_gc_write(s_gc_idx, val);
            break;

        case VGA_PORT_CRTC_COL_IDX:
        case VGA_PORT_CRTC_MONO_IDX:
            if ((port == VGA_PORT_CRTC_COL_IDX && is_color_mode()) ||
                (port == VGA_PORT_CRTC_MONO_IDX && !is_color_mode())) {
                s_crtc_idx = (BYTE)(val & 0x1Fu);
            }
            break;

        case VGA_PORT_CRTC_COL_DATA:
        case VGA_PORT_CRTC_MONO_DATA:
            if ((port == VGA_PORT_CRTC_COL_DATA && is_color_mode()) ||
                (port == VGA_PORT_CRTC_MONO_DATA && !is_color_mode())) {
                vga_crtc_write(s_crtc_idx, val);
            }
            break;

        case VGA_PORT_ST1_COL:
        case VGA_PORT_ST1_MONO:
            s_feature_ctrl = val;
            break;

        default:
            break;
    }
}

WASM_EXPORT BYTE vga_io_read8(DWORD port) {
    ensure_init();
    s_io_reads++;

    switch (port) {
        case VGA_PORT_ATTR_IDX_DATA:
            if (s_attr_flip_flop == 0u) {
                return (BYTE)(s_attr_idx | s_attr_pas);
            }
            return vga_attr_read(s_attr_idx);

        case VGA_PORT_ATTR_READ:
            return vga_attr_read(s_attr_idx);

        case VGA_PORT_MISC_W_ST0_R:
            return 0x10u; /* Switch sense bit */

        case VGA_PORT_MISC_R:
            return s_misc_output;

        case VGA_PORT_FEAT_R:
            return s_feature_ctrl;

        case VGA_PORT_SEQ_IDX:
            return s_seq_idx;

        case VGA_PORT_SEQ_DATA:
            return vga_seq_read(s_seq_idx);

        case VGA_PORT_DAC_MASK:
            return s_dac_mask;

        case VGA_PORT_DAC_R_STATE:
            return s_dac_state;

        case VGA_PORT_DAC_W_IDX:
            return s_dac_write_idx;

        case VGA_PORT_DAC_DATA: {
            DWORD off = (DWORD)s_dac_read_idx * 3u + (DWORD)s_dac_sub_idx;
            BYTE v = s_dac_rgb[off];
            s_dac_sub_idx++;
            if (s_dac_sub_idx >= 3u) {
                s_dac_sub_idx = 0u;
                s_dac_read_idx = (BYTE)(s_dac_read_idx + 1u);
            }
            return v;
        }

        case VGA_PORT_GC_IDX:
            return s_gc_idx;

        case VGA_PORT_GC_DATA:
            return vga_gc_read(s_gc_idx);

        case VGA_PORT_CRTC_COL_IDX:
        case VGA_PORT_CRTC_MONO_IDX:
            if ((port == VGA_PORT_CRTC_COL_IDX && is_color_mode()) ||
                (port == VGA_PORT_CRTC_MONO_IDX && !is_color_mode())) {
                return s_crtc_idx;
            }
            return 0xFFu;

        case VGA_PORT_CRTC_COL_DATA:
        case VGA_PORT_CRTC_MONO_DATA:
            if ((port == VGA_PORT_CRTC_COL_DATA && is_color_mode()) ||
                (port == VGA_PORT_CRTC_MONO_DATA && !is_color_mode())) {
                return vga_crtc_read(s_crtc_idx);
            }
            return 0xFFu;

        case VGA_PORT_ST1_COL:
        case VGA_PORT_ST1_MONO:
            return vga_attr_reset_flip_flop();

        default:
            return 0xFFu;
    }
}

WASM_EXPORT void vga_io_write16(DWORD port, WORD val) {
    ensure_init();
    s_io_writes++;
    if (port == VBE_PORT_INDEX) {
        s_vbe_idx = val;
    } else if (port == VBE_PORT_DATA) {
        vbe_write_reg(s_vbe_idx, val);
    } else {
        vga_io_write8(port, (BYTE)(val & 0xFFu));
        vga_io_write8(port + 1u, (BYTE)((val >> 8) & 0xFFu));
    }
}

WASM_EXPORT WORD vga_io_read16(DWORD port) {
    ensure_init();
    s_io_reads++;
    if (port == VBE_PORT_INDEX) {
        return s_vbe_idx;
    }
    if (port == VBE_PORT_DATA) {
        return vbe_read_reg(s_vbe_idx);
    }
    WORD lo = (WORD)vga_io_read8(port);
    WORD hi = (WORD)vga_io_read8(port + 1u);
    return (WORD)(lo | (hi << 8));
}

/* ---- Cursor position and shape decoder ---- */

WASM_EXPORT DWORD vga_start_address(void) {
    ensure_init();
    return ((DWORD)s_crtc[0x0Cu] << 8) | (DWORD)s_crtc[0x0Du];
}

WASM_EXPORT DWORD vga_cursor_offset(void) {
    ensure_init();
    return ((DWORD)s_crtc[0x0Eu] << 8) | (DWORD)s_crtc[0x0Fu];
}

WASM_EXPORT void vga_set_cursor_offset(DWORD offset) {
    ensure_init();
    WORD off = (WORD)(offset & 0xFFFFu);
    s_crtc[0x0Eu] = (BYTE)((off >> 8) & 0xFFu);
    s_crtc[0x0Fu] = (BYTE)(off & 0xFFu);
}

WASM_EXPORT DWORD vga_cursor_row(void) {
    ensure_init();
    DWORD start = vga_start_address();
    DWORD cur = vga_cursor_offset();
    if (cur < start) {
        return 0u;
    }
    DWORD rel = cur - start;
    return rel / VGA_TEXT_COLS;
}

WASM_EXPORT DWORD vga_cursor_col(void) {
    ensure_init();
    DWORD start = vga_start_address();
    DWORD cur = vga_cursor_offset();
    if (cur < start) {
        return 0u;
    }
    DWORD rel = cur - start;
    return rel % VGA_TEXT_COLS;
}

WASM_EXPORT DWORD vga_cursor_visible(void) {
    ensure_init();
    /* Bit 5 of CRTC[0x0A] disables cursor display. */
    return ((s_crtc[0x0Au] & 0x20u) == 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD vga_cursor_start_line(void) {
    ensure_init();
    return (DWORD)(s_crtc[0x0Au] & 0x1Fu);
}

WASM_EXPORT DWORD vga_cursor_end_line(void) {
    ensure_init();
    return (DWORD)(s_crtc[0x0Bu] & 0x1Fu);
}

WASM_EXPORT DWORD vga_cursor_skew(void) {
    ensure_init();
    return (DWORD)((s_crtc[0x0Bu] >> 5) & 0x03u);
}

WASM_EXPORT DWORD vga_char_height(void) {
    ensure_init();
    DWORD h = (DWORD)(s_crtc[0x09u] & 0x1Fu) + 1u;
    if (h > VGA_FONT_MAX_HEIGHT) {
        h = VGA_FONT_MAX_HEIGHT;
    }
    return h;
}

WASM_EXPORT DWORD vga_text_blink_enabled(void) {
    ensure_init();
    return ((s_attr[0x10u] & 0x08u) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD vga_graphics_mode_enabled(void) {
    ensure_init();
    return ((s_attr[0x10u] & 0x01u) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD vga_display_width(void) {
    ensure_init();
    if (vbe_is_enabled()) {
        return (DWORD)s_vbe[VBE_DISPI_INDEX_XRES];
    }
    if (vga_graphics_mode_enabled()) {
        DWORD hdisp = ((DWORD)s_crtc[0x01u] + 1u) * 8u;
        return hdisp;
    }
    return VGA_TEXT_FB_WIDTH;
}

WASM_EXPORT DWORD vga_display_height(void) {
    ensure_init();
    if (vbe_is_enabled()) {
        return (DWORD)s_vbe[VBE_DISPI_INDEX_YRES];
    }
    if (vga_graphics_mode_enabled()) {
        DWORD vde = (DWORD)s_crtc[0x12u];
        vde |= ((DWORD)(s_crtc[0x07u] & 0x02u)) << 7;
        vde |= ((DWORD)(s_crtc[0x07u] & 0x40u)) << 3;
        return vde + 1u;
    }
    return VGA_TEXT_ROWS * vga_char_height();
}

/* ---- Text VRAM and font buffers ---- */

WASM_EXPORT DWORD vga_text_vram_ptr(void) {
    ensure_init();
    return (DWORD)(uintptr_t)s_text_vram;
}

WASM_EXPORT DWORD vga_font_ptr(void) {
    ensure_init();
    return (DWORD)(uintptr_t)s_font_8x16;
}

WASM_EXPORT DWORD vga_fb_ptr(void) {
    ensure_init();
    return (DWORD)(uintptr_t)s_rgba_fb;
}

WASM_EXPORT void vga_text_write_cell(BYTE row, BYTE col, BYTE ch, BYTE attr) {
    ensure_init();
    if (row >= VGA_TEXT_ROWS || col >= VGA_TEXT_COLS) {
        return;
    }
    DWORD off = ((DWORD)row * VGA_TEXT_COLS + (DWORD)col) * 2u;
    s_text_vram[off + 0u] = ch;
    s_text_vram[off + 1u] = attr;
}

WASM_EXPORT WORD vga_text_read_cell(BYTE row, BYTE col) {
    ensure_init();
    if (row >= VGA_TEXT_ROWS || col >= VGA_TEXT_COLS) {
        return 0u;
    }
    DWORD off = ((DWORD)row * VGA_TEXT_COLS + (DWORD)col) * 2u;
    return (WORD)((DWORD)s_text_vram[off + 0u] | ((DWORD)s_text_vram[off + 1u] << 8));
}

WASM_EXPORT void vga_font_write_row(BYTE glyph, BYTE scanline, BYTE bits) {
    ensure_init();
    if (scanline >= VGA_FONT_MAX_HEIGHT) {
        return;
    }
    s_font_8x16[(DWORD)glyph * VGA_FONT_MAX_HEIGHT + (DWORD)scanline] = bits;
}

/* ---- 80x25 VGA text-mode RGBA32 cell renderer ---- */

INTERNAL DWORD resolve_attr_color(BYTE index4) {
    BYTE pal_idx = s_attr[index4 & 0x0Fu];
    return s_dac_rgba32[pal_idx & s_dac_mask];
}

INTERNAL void render_cell_into(BYTE ch, BYTE attr, BYTE row, BYTE col,
                               DWORD cell_h, BYTE blink_on,
                               DWORD cur_row, DWORD cur_col,
                               DWORD cur_vis, DWORD cur_start, DWORD cur_end,
                               DWORD stride_px, DWORD *out_rgba) {
    DWORD fg_idx = (DWORD)(attr & 0x0Fu);
    DWORD bg_idx = (DWORD)((attr >> 4) & 0x0Fu);
    BYTE blink_enabled = vga_text_blink_enabled() ? 1u : 0u;
    BYTE cell_blink_hide = 0u;

    if (blink_enabled) {
        if ((bg_idx & 0x08u) != 0u && !blink_on) {
            cell_blink_hide = 1u;
        }
        bg_idx &= 0x07u;
    }

    DWORD fg = resolve_attr_color((BYTE)fg_idx);
    DWORD bg = resolve_attr_color((BYTE)bg_idx);
    DWORD is_cursor = (cur_vis && blink_on &&
                       (DWORD)row == cur_row && (DWORD)col == cur_col) ? 1u : 0u;

    DWORD base_x = (DWORD)col * 8u;
    DWORD base_y = (DWORD)row * cell_h;
    DWORD glyph_off = (DWORD)ch * VGA_FONT_MAX_HEIGHT;

    for (DWORD y = 0u; y < cell_h; y++) {
        BYTE row_bits = cell_blink_hide ? 0x00u : s_font_8x16[glyph_off + y];
        DWORD cur_hit = (is_cursor && y >= cur_start && y <= cur_end) ? 1u : 0u;
        DWORD *dst = out_rgba + ((base_y + y) * stride_px + base_x);
        for (DWORD x = 0u; x < 8u; x++) {
            BYTE mask = (BYTE)(0x80u >> x);
            DWORD pixel_on = ((row_bits & mask) != 0u) ? 1u : 0u;
            if (cur_hit) {
                dst[x] = fg;
            } else {
                dst[x] = pixel_on ? fg : bg;
            }
        }
    }
}

WASM_EXPORT void vga_render_text_cell(BYTE ch, BYTE attr, BYTE row, BYTE col,
                                      DWORD stride_px, DWORD out_rgba_ptr) {
    ensure_init();
    if (row >= VGA_TEXT_ROWS || col >= VGA_TEXT_COLS || out_rgba_ptr == 0u) {
        return;
    }
    DWORD cell_h = vga_char_height();
    DWORD *out_rgba = (DWORD *)(uintptr_t)out_rgba_ptr;
    render_cell_into(ch, attr, row, col, cell_h, 1u,
                     0xFFFFFFFFu, 0xFFFFFFFFu, 0u, 0u, 0u,
                     stride_px, out_rgba);
}

WASM_EXPORT DWORD vga_render_text_screen(BYTE blink_on) {
    ensure_init();
    DWORD cell_h = vga_char_height();
    DWORD cur_row = vga_cursor_row();
    DWORD cur_col = vga_cursor_col();
    DWORD cur_vis = vga_cursor_visible();
    DWORD cur_start = vga_cursor_start_line();
    DWORD cur_end = vga_cursor_end_line();
    DWORD start_addr = vga_start_address();

    /* If attribute PAS bit is cleared, screen output is blanked to border color. */
    if (s_attr_pas == 0u) {
        DWORD border = s_dac_rgba32[s_attr[0x11u] & s_dac_mask];
        DWORD pixels = VGA_TEXT_FB_WIDTH * (VGA_TEXT_ROWS * cell_h);
        for (DWORD i = 0u; i < pixels; i++) {
            s_rgba_fb[i] = border;
        }
        return pixels;
    }

    for (DWORD row = 0u; row < VGA_TEXT_ROWS; row++) {
        for (DWORD col = 0u; col < VGA_TEXT_COLS; col++) {
            DWORD cell_idx = (start_addr + row * VGA_TEXT_COLS + col) % VGA_TEXT_CELLS;
            BYTE ch = s_text_vram[cell_idx * 2u + 0u];
            BYTE attr = s_text_vram[cell_idx * 2u + 1u];
            render_cell_into(ch, attr, (BYTE)row, (BYTE)col, cell_h, blink_on,
                             cur_row, cur_col, cur_vis, cur_start, cur_end,
                             VGA_TEXT_FB_WIDTH, s_rgba_fb);
        }
    }
    return VGA_TEXT_FB_WIDTH * (VGA_TEXT_ROWS * cell_h);
}

/* ---- Telemetry ---- */

WASM_EXPORT DWORD vga_io_read_count(void) {
    return s_io_reads;
}

WASM_EXPORT DWORD vga_io_write_count(void) {
    return s_io_writes;
}
