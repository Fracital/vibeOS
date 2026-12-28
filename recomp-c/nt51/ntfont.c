/*
 * NT 5.1 (Windows XP SP1) NTVDM Font Driver (ntfont) glyph bitmap packing,
 * scanline scaling, half/full-width blitting, font header helpers, and
 * 64-slot LRU cache tracker, ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/dev/ntfont/ntfont.inc:
 *       MAX_LOW (25), MAX_CUL (80), MaxFunc (1Dh), MaxCmd (24),
 *       VECTOR_SEG (0000h), WORK_SEG (0040h), FULLSCREEN (1),
 *       REQ_HEADER layout (lengt, unit, ccode, stat, reserv[8], media,
 *         xfer, xseg, cmd_off, cmd_seg),
 *       fNEXTLINK (-1), fCHARDEVICE (8000h), fOPENCLOSE (0040h),
 *       fDONE (0100h), fERROR (8000h), fWRITE_E (000Ah), fREAD_E (000Bh),
 *       fUNKNOWN_E (0003h), fDELETE (2), fINSERT (4), fSEARCH (8).
 *   - base/mvdm/dos/v86/dev/ntfont/ntfont.asm:
 *       Device header name: 'NTFONT$$' (8 bytes),
 *       Error codes: NO_ERROR (00h), IRREGAL_FONT_TYPE (01h),
 *         IRREGAL_BL (02h), IRREGAL_FONT_SIZE (03h),
 *         IRREGAL_CODE_PAGE (04h), IRREGAL_CODE_NUMBER (05h),
 *         READ_ONLY_FONT (06h),
 *       FONT_ENABLE (0001h), FONTCNF_SIZE (8),
 *       FONT_CONF (READ_WRITE, FONT_TYPE, FONT_SIZE, FONT_ADDR, FONT_FLAG),
 *       CACHE_SIZE (260h), qbuf_size (64),
 *       font_read_write_table (read/write x SBCS/DBCS):
 *         SBCS: 060Ch (6x12), 0810h (8x16), 0813h (8x19), 0C18h (12x24),
 *         DBCS: 0C0Ch (12x12), 1010h (16x16), 1818h (24x24),
 *       Int15_dispatch (AH=50h, AL=0/1, BH=0/1, BL=0, BP=0, DX=FONT_SIZE).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from ntfont.inc ---- */

#define NTFONT_MAX_ROW          25u      /* MAX_LOW */
#define NTFONT_MAX_COL          80u      /* MAX_CUL */
#define NTFONT_MAX_FUNC         0x1Du    /* MaxFunc */
#define NTFONT_MAX_CMD          24u      /* MaxCmd */

#define NTFONT_FCHARDEVICE      0x8000u  /* fCHARDEVICE */
#define NTFONT_FOPENCLOSE       0x0040u  /* fOPENCLOSE */
#define NTFONT_FDONE            0x0100u  /* fDONE */
#define NTFONT_FERROR           0x8000u  /* fERROR */
#define NTFONT_FWRITE_E         0x000Au  /* fWRITE_E */
#define NTFONT_FREAD_E          0x000Bu  /* fREAD_E */
#define NTFONT_FUNKNOWN_E       0x0003u  /* fUNKNOWN_E */

/* ---- Constants from ntfont.asm ---- */

#define NTFONT_NO_ERROR         0x00u    /* NO_ERROR */
#define NTFONT_ERR_FONT_TYPE    0x01u    /* IRREGAL_FONT_TYPE */
#define NTFONT_ERR_BL           0x02u    /* IRREGAL_BL */
#define NTFONT_ERR_FONT_SIZE    0x03u    /* IRREGAL_FONT_SIZE */
#define NTFONT_ERR_CODE_PAGE    0x04u    /* IRREGAL_CODE_PAGE */
#define NTFONT_ERR_CODE_NUMBER  0x05u    /* IRREGAL_CODE_NUMBER */
#define NTFONT_ERR_READ_ONLY    0x06u    /* READ_ONLY_FONT */
#define NTFONT_PASSTHROUGH      0xFFu    /* go_org_int15 */

#define NTFONT_FONT_ENABLE      0x0001u  /* FONT_ENABLE */
#define NTFONT_TYPE_SBCS        0u
#define NTFONT_TYPE_DBCS        1u
#define NTFONT_OP_READ          0u
#define NTFONT_OP_WRITE         1u

#define NTFONT_FONTCNF_SIZE     8u       /* FONTCNF_SIZE */
#define NTFONT_ORIG_CACHE_SIZE  0x260u   /* CACHE_SIZE */
#define NTFONT_QBUF_SIZE        64u      /* qbuf_size */

#define NTFONT_CACHE_SLOTS      64u
#define NTFONT_CACHE_MISS       0xFFFFFFFFu
#define NTFONT_CACHE_HIT_FLAG   0x80000000u

#define NTFONT_SCRATCH_SIZE     4096u
#define NTFONT_RESIZE_TMP_SIZE  512u
#define NTFONT_MAX_WIDTH        64u
#define NTFONT_MAX_HEIGHT       64u

#define NTFONT_BLIT_COPY        0u
#define NTFONT_BLIT_OR          1u
#define NTFONT_BLIT_XOR         2u
#define NTFONT_BLIT_AND         3u

/* ---- Static FONT_CONF table matching font_read_write_table in ntfont.asm ---- */

struct ntfont_conf_entry {
    uint8_t  read_write;
    uint8_t  font_type;
    uint16_t font_size;
    uint16_t font_addr;
    uint16_t font_flag;
};

#define NTFONT_TABLE_COUNT 14u

static struct ntfont_conf_entry g_font_table[NTFONT_TABLE_COUNT] = {
    { 0u, 0u, 0x060Cu, 0x0100u, 0u }, /* read_SBCS_06x12 */
    { 0u, 0u, 0x0810u, 0x0110u, 0u }, /* read_SBCS_08x16 */
    { 0u, 0u, 0x0813u, 0x0120u, 0u }, /* read_SBCS_08x19 */
    { 0u, 0u, 0x0C18u, 0x0130u, 0u }, /* read_SBCS_12x24 */
    { 0u, 1u, 0x0C0Cu, 0x0140u, 0u }, /* read_DBCS_12x12 */
    { 0u, 1u, 0x1010u, 0x0150u, 0u }, /* read_DBCS_16x16 */
    { 0u, 1u, 0x1818u, 0x0160u, 0u }, /* read_DBCS_24x24 */
    { 1u, 0u, 0x060Cu, 0x0200u, 0u }, /* write_SBCS_06x12 */
    { 1u, 0u, 0x0810u, 0x0210u, 0u }, /* write_SBCS_08x16 */
    { 1u, 0u, 0x0813u, 0x0220u, 0u }, /* write_SBCS_08x19 */
    { 1u, 0u, 0x0C18u, 0x0230u, 0u }, /* write_SBCS_12x24 */
    { 1u, 1u, 0x0C0Cu, 0x0240u, 0u }, /* write_DBCS_12x12 */
    { 1u, 1u, 0x1010u, 0x0250u, 0u }, /* write_DBCS_16x16 */
    { 1u, 1u, 0x1818u, 0x0260u, 0u }  /* write_DBCS_24x24 */
};

/* ---- Static scratch and temporary buffers ---- */

static uint8_t g_scratch[NTFONT_SCRATCH_SIZE];
static uint8_t g_resize_tmp[NTFONT_RESIZE_TMP_SIZE];

/* ---- Static 64-slot LRU font cache tracker ---- */

struct ntfont_cache_slot {
    uint32_t codepage;
    uint32_t char_code;
    uint32_t last_used;
    uint8_t  valid;
};

static struct ntfont_cache_slot g_cache[NTFONT_CACHE_SLOTS];
static uint32_t g_cache_clock = 0u;
static uint32_t g_cache_hits = 0u;
static uint32_t g_cache_misses = 0u;
static uint32_t g_cache_evictions = 0u;

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

static void nf_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void nf_write_u16_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
}

static void nf_write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint8_t nf_tail_mask(uint32_t width) {
    uint32_t rem = width & 7u;
    if (rem == 0u) {
        return 0xFFu;
    }
    return (uint8_t)(0xFFu << (8u - rem));
}

/* ---- Scratch buffer access ---- */

WASM_EXPORT uint32_t ntfont_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t ntfont_get_scratch_size(void) {
    return NTFONT_SCRATCH_SIZE;
}

/* ---- Font size encoding / decoding (FONT_CONF.FONT_SIZE) ---- */

WASM_EXPORT uint32_t ntfont_encode_font_size(uint32_t width, uint32_t height) {
    return ((width & 0xFFu) << 8) | (height & 0xFFu);
}

WASM_EXPORT uint32_t ntfont_decode_width(uint32_t font_size_word) {
    return (font_size_word >> 8) & 0xFFu;
}

WASM_EXPORT uint32_t ntfont_decode_height(uint32_t font_size_word) {
    return font_size_word & 0xFFu;
}

/* ---- Glyph cell dimension and byte-size calculator ---- */

WASM_EXPORT uint32_t ntfont_row_stride(uint32_t width) {
    if (width == 0u) {
        return 0u;
    }
    return (width + 7u) >> 3;
}

WASM_EXPORT uint32_t ntfont_glyph_bytes(uint32_t width, uint32_t height) {
    uint32_t stride = ntfont_row_stride(width);
    return stride * height;
}

/*
 * Standard cell dimension calculator for EGA/VGA/CGA and NT 5.1 NTFONT modes.
 * mode_id:
 *   0 = 8x8   (CGA/VGA)     / DBCS 16x16
 *   1 = 8x14  (EGA)         / DBCS 16x14
 *   2 = 8x16  (VGA)         / DBCS 16x16
 *   3 = 8x19  (NT51 DOS/V)  / DBCS 16x19
 *   4 = 6x12  (NT51 DOS/V)  / DBCS 12x12
 *   5 = 12x24 (NT51 DOS/V)  / DBCS 24x24
 *   6 = 16x16 (DBCS cell)
 *   7 = 16x19 (DBCS cell)
 * Writes { width, height, stride, cell_bytes } as 4x uint32_t LE to out_ptr
 * when out_ptr is nonzero, and returns cell_bytes (0 for invalid mode_id).
 */
WASM_EXPORT uint32_t ntfont_calc_cell_info(
    uint32_t mode_id,
    uint32_t is_dbcs,
    uint32_t out_ptr
) {
    uint32_t width = 0u;
    uint32_t height = 0u;
    uint32_t stride;
    uint32_t bytes;

    switch (mode_id) {
        case 0u:
            width = (is_dbcs != 0u) ? 16u : 8u;
            height = (is_dbcs != 0u) ? 16u : 8u;
            break;
        case 1u:
            width = (is_dbcs != 0u) ? 16u : 8u;
            height = 14u;
            break;
        case 2u:
            width = (is_dbcs != 0u) ? 16u : 8u;
            height = 16u;
            break;
        case 3u:
            width = (is_dbcs != 0u) ? 16u : 8u;
            height = 19u;
            break;
        case 4u:
            width = (is_dbcs != 0u) ? 12u : 6u;
            height = 12u;
            break;
        case 5u:
            width = (is_dbcs != 0u) ? 24u : 12u;
            height = 24u;
            break;
        case 6u:
            width = 16u;
            height = 16u;
            break;
        case 7u:
            width = 16u;
            height = 19u;
            break;
        default:
            return 0u;
    }

    stride = (width + 7u) >> 3;
    bytes = stride * height;

    if (out_ptr != 0u) {
        uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
        nf_write_u32_le(out + 0u, width);
        nf_write_u32_le(out + 4u, height);
        nf_write_u32_le(out + 8u, stride);
        nf_write_u32_le(out + 12u, bytes);
    }

    return bytes;
}

WASM_EXPORT uint32_t ntfont_glyph_offset(
    uint32_t base_ptr,
    uint32_t glyph_index,
    uint32_t width,
    uint32_t height
) {
    uint32_t bytes = ntfont_glyph_bytes(width, height);
    return base_ptr + (glyph_index * bytes);
}

/*
 * Check whether byte_val is a DBCS lead byte for the given DOS/Windows codepage.
 * CP932 (Japanese Shift-JIS, matches ntfont.asm 8140h..83A0h range): 81-9F, E0-FC.
 * CP936 (Simplified Chinese), CP949 (Korean), CP950 (Traditional Chinese): 81-FE.
 */
WASM_EXPORT uint32_t ntfont_is_dbcs_lead_byte(uint32_t codepage, uint8_t byte_val) {
    if (codepage == 932u) {
        if ((byte_val >= 0x81u && byte_val <= 0x9Fu) ||
            (byte_val >= 0xE0u && byte_val <= 0xFCu)) {
            return 1u;
        }
        return 0u;
    }
    if (codepage == 936u || codepage == 949u || codepage == 950u) {
        if (byte_val >= 0x81u && byte_val <= 0xFEu) {
            return 1u;
        }
        return 0u;
    }
    return 0u;
}

/* ---- NT 5.1 device driver header, REQ_HEADER, and Int15_dispatch helpers ---- */

WASM_EXPORT uint32_t ntfont_get_table_count(void) {
    return NTFONT_TABLE_COUNT;
}

WASM_EXPORT uint32_t ntfont_set_table_enable(
    uint32_t font_size_word,
    uint32_t font_type,
    uint32_t enable
) {
    uint32_t i;
    uint32_t matched = 0u;
    uint16_t flag = (enable != 0u) ? (uint16_t)NTFONT_FONT_ENABLE : 0u;
    uint16_t sz = (uint16_t)(font_size_word & 0xFFFFu);
    uint8_t ft = (uint8_t)(font_type & 0xFFu);

    for (i = 0u; i < NTFONT_TABLE_COUNT; i++) {
        if (g_font_table[i].font_size == sz && g_font_table[i].font_type == ft) {
            g_font_table[i].font_flag = flag;
            matched++;
        }
    }
    return matched;
}

WASM_EXPORT uint32_t ntfont_enable_all_fonts(uint32_t enable) {
    uint32_t i;
    uint16_t flag = (enable != 0u) ? (uint16_t)NTFONT_FONT_ENABLE : 0u;
    for (i = 0u; i < NTFONT_TABLE_COUNT; i++) {
        g_font_table[i].font_flag = flag;
    }
    return NTFONT_TABLE_COUNT;
}

WASM_EXPORT uint32_t ntfont_get_table_entry(uint32_t index, uint32_t out_ptr) {
    uint8_t *out;
    if (index >= NTFONT_TABLE_COUNT || out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = g_font_table[index].read_write;
    out[1] = g_font_table[index].font_type;
    nf_write_u16_le(out + 2u, g_font_table[index].font_size);
    nf_write_u16_le(out + 4u, g_font_table[index].font_addr);
    nf_write_u16_le(out + 6u, g_font_table[index].font_flag);
    return NTFONT_FONTCNF_SIZE;
}

/*
 * Mirrors Int15_dispatch in ntfont.asm:
 *   AH=50h, AL=0(read)|1(write), BH=0(SBCS)|1(DBCS), BL=0, BP=0, DX=font_size.
 * Returns NO_ERROR (0), IRREGAL_* (1..4), or 0xFF (passthrough to original INT 15h).
 */
WASM_EXPORT uint32_t ntfont_validate_int15_50(
    uint8_t  ah,
    uint8_t  al,
    uint8_t  bh,
    uint8_t  bl,
    uint32_t bp,
    uint32_t font_size_word
) {
    uint32_t i;
    uint16_t sz = (uint16_t)(font_size_word & 0xFFFFu);

    if (ah != 0x50u) {
        return NTFONT_PASSTHROUGH;
    }
    if (al != NTFONT_OP_READ && al != NTFONT_OP_WRITE) {
        return NTFONT_PASSTHROUGH;
    }
    if (bh != NTFONT_TYPE_SBCS && bh != NTFONT_TYPE_DBCS) {
        return NTFONT_ERR_FONT_TYPE;
    }
    if (bl != 0u) {
        return NTFONT_ERR_BL;
    }
    if ((bp & 0xFFFFu) != 0u) {
        return NTFONT_ERR_CODE_PAGE;
    }

    for (i = 0u; i < NTFONT_TABLE_COUNT; i++) {
        if (g_font_table[i].read_write == al &&
            g_font_table[i].font_type == bh &&
            g_font_table[i].font_size == sz &&
            g_font_table[i].font_flag == NTFONT_FONT_ENABLE) {
            return NTFONT_NO_ERROR;
        }
    }
    return NTFONT_ERR_FONT_SIZE;
}

/*
 * Writes the 18-byte DOS character device driver header from ntfont.asm:
 *   offset 0: fNEXTLINK (0xFFFFFFFF)
 *   offset 4: fCHARDEVICE | fOPENCLOSE (0x8040)
 *   offset 6: Strat offset (0x0000)
 *   offset 8: Intr offset (0x0000)
 *   offset 10: 'NTFONT$$'
 */
WASM_EXPORT uint32_t ntfont_write_device_header(uint32_t out_ptr) {
    static const uint8_t dev_name[8] = {
        'N', 'T', 'F', 'O', 'N', 'T', '$', '$'
    };
    uint8_t *out;
    uint32_t i;

    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    nf_write_u32_le(out + 0u, 0xFFFFFFFFu);
    nf_write_u16_le(out + 4u, NTFONT_FCHARDEVICE | NTFONT_FOPENCLOSE);
    nf_write_u16_le(out + 6u, 0u);
    nf_write_u16_le(out + 8u, 0u);
    for (i = 0u; i < 8u; i++) {
        out[10u + i] = dev_name[i];
    }
    return 18u;
}

/*
 * Mirrors Intr/Dispatch in ntfont.asm:
 * Reads ccode at offset 2 of REQ_HEADER and returns status word.
 * Supported command codes: 0 (Init), 13 (Open), 14 (Close).
 */
WASM_EXPORT uint32_t ntfont_dispatch_req_cmd(uint32_t hdr_ptr) {
    uint8_t *hdr;
    uint8_t ccode;
    uint32_t status;

    if (hdr_ptr == 0u) {
        return NTFONT_FDONE | NTFONT_FERROR | NTFONT_FUNKNOWN_E;
    }
    hdr = (uint8_t *)(uintptr_t)hdr_ptr;
    ccode = hdr[2];

    if (ccode == 0u || ccode == 13u || ccode == 14u) {
        status = NTFONT_FDONE;
    } else if (ccode > NTFONT_MAX_CMD) {
        status = NTFONT_FDONE | NTFONT_FERROR | NTFONT_FUNKNOWN_E;
    } else {
        status = NTFONT_FDONE | NTFONT_FERROR | NTFONT_FUNKNOWN_E;
    }
    nf_write_u16_le(hdr + 3u, status);
    return status;
}

/*
 * Writes a compact 16-byte little-endian font header helper block:
 *   0..3:  'N', 'T', 'F', '1'
 *   4:     font_type (0=SBCS, 1=DBCS)
 *   5:     width
 *   6:     height
 *   7:     row_stride
 *   8..9:  cell_bytes (u16 LE)
 *   10..11: codepage (u16 LE)
 *   12..13: glyph_count (u16 LE)
 *   14..15: flags (FONT_ENABLE)
 */
WASM_EXPORT uint32_t ntfont_write_font_header(
    uint32_t out_ptr,
    uint32_t font_type,
    uint32_t width,
    uint32_t height,
    uint32_t codepage,
    uint32_t glyph_count
) {
    uint8_t *out;
    uint32_t stride;
    uint32_t cell_bytes;

    if (out_ptr == 0u) {
        return 0u;
    }
    stride = ntfont_row_stride(width);
    cell_bytes = stride * height;
    out = (uint8_t *)(uintptr_t)out_ptr;

    out[0] = 'N';
    out[1] = 'T';
    out[2] = 'F';
    out[3] = '1';
    out[4] = (uint8_t)(font_type & 0xFFu);
    out[5] = (uint8_t)(width & 0xFFu);
    out[6] = (uint8_t)(height & 0xFFu);
    out[7] = (uint8_t)(stride & 0xFFu);
    nf_write_u16_le(out + 8u, cell_bytes);
    nf_write_u16_le(out + 10u, codepage);
    nf_write_u16_le(out + 12u, glyph_count);
    nf_write_u16_le(out + 14u, NTFONT_FONT_ENABLE);
    return 16u;
}

/* ---- 1bpp glyph packing / unpacking ---- */

WASM_EXPORT uint32_t ntfont_pack_glyph_bits(
    uint32_t src_bits_ptr,
    uint32_t width,
    uint32_t height,
    uint32_t dst_ptr
) {
    const uint8_t *src;
    uint8_t *dst;
    uint32_t stride;
    uint32_t y;
    uint32_t x;

    if (src_bits_ptr == 0u || dst_ptr == 0u || width == 0u || height == 0u) {
        return 0u;
    }
    if (width > NTFONT_MAX_WIDTH || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_bits_ptr;
    dst = (uint8_t *)(uintptr_t)dst_ptr;
    stride = ntfont_row_stride(width);
    nf_zero_bytes(dst, stride * height);

    for (y = 0u; y < height; y++) {
        uint8_t *row_dst = dst + (y * stride);
        const uint8_t *row_src = src + (y * width);
        for (x = 0u; x < width; x++) {
            if (row_src[x] != 0u) {
                row_dst[x >> 3] |= (uint8_t)(0x80u >> (x & 7u));
            }
        }
    }
    return stride * height;
}

WASM_EXPORT uint32_t ntfont_unpack_glyph_bits(
    uint32_t src_ptr,
    uint32_t width,
    uint32_t height,
    uint32_t dst_bits_ptr
) {
    const uint8_t *src;
    uint8_t *dst;
    uint32_t stride;
    uint32_t y;
    uint32_t x;

    if (src_ptr == 0u || dst_bits_ptr == 0u || width == 0u || height == 0u) {
        return 0u;
    }
    if (width > NTFONT_MAX_WIDTH || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_ptr;
    dst = (uint8_t *)(uintptr_t)dst_bits_ptr;
    stride = ntfont_row_stride(width);

    for (y = 0u; y < height; y++) {
        const uint8_t *row_src = src + (y * stride);
        uint8_t *row_dst = dst + (y * width);
        for (x = 0u; x < width; x++) {
            uint8_t bit = (uint8_t)((row_src[x >> 3] >> (7u - (x & 7u))) & 1u);
            row_dst[x] = bit;
        }
    }
    return width * height;
}

/* ---- Nearest-neighbor 1bpp vertical resize (8x16 <-> 8x14 <-> 8x8 <-> 8x19) ---- */

WASM_EXPORT uint32_t ntfont_resize_vertical(
    uint32_t src_ptr,
    uint32_t width,
    uint32_t src_h,
    uint32_t dst_ptr,
    uint32_t dst_h
) {
    const uint8_t *src;
    uint8_t *dst;
    uint32_t stride;
    uint32_t dst_bytes;
    uint32_t y;
    uint32_t b;
    uint32_t in_place;

    if (src_ptr == 0u || dst_ptr == 0u || width == 0u || src_h == 0u || dst_h == 0u) {
        return 0u;
    }
    if (width > NTFONT_MAX_WIDTH || src_h > NTFONT_MAX_HEIGHT || dst_h > NTFONT_MAX_HEIGHT) {
        return 0u;
    }

    stride = ntfont_row_stride(width);
    dst_bytes = stride * dst_h;
    if (dst_bytes > NTFONT_RESIZE_TMP_SIZE) {
        return 0u;
    }

    src = (const uint8_t *)(uintptr_t)src_ptr;
    dst = (uint8_t *)(uintptr_t)dst_ptr;
    in_place = (src_ptr == dst_ptr) ? 1u : 0u;

    for (y = 0u; y < dst_h; y++) {
        uint32_t sy = (y * src_h) / dst_h;
        const uint8_t *row_src = src + (sy * stride);
        uint8_t *row_out = (in_place != 0u)
            ? (g_resize_tmp + (y * stride))
            : (dst + (y * stride));
        for (b = 0u; b < stride; b++) {
            row_out[b] = row_src[b];
        }
    }

    if (in_place != 0u) {
        for (b = 0u; b < dst_bytes; b++) {
            dst[b] = g_resize_tmp[b];
        }
    }

    return dst_bytes;
}

/* ---- Half-width <-> full-width combine, split, stretch, and blit ---- */

/*
 * Combine two 8xH half-width 1bpp glyphs into one 16xH full-width glyph.
 */
WASM_EXPORT uint32_t ntfont_combine_half_to_full(
    uint32_t left_ptr,
    uint32_t right_ptr,
    uint32_t height,
    uint32_t dst_ptr
) {
    const uint8_t *left;
    const uint8_t *right;
    uint8_t *dst;
    uint32_t y;

    if (dst_ptr == 0u || height == 0u || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }
    left = (const uint8_t *)(uintptr_t)left_ptr;
    right = (const uint8_t *)(uintptr_t)right_ptr;
    dst = (uint8_t *)(uintptr_t)dst_ptr;

    for (y = 0u; y < height; y++) {
        dst[y * 2u] = (left_ptr != 0u) ? left[y] : 0u;
        dst[y * 2u + 1u] = (right_ptr != 0u) ? right[y] : 0u;
    }
    return height * 2u;
}

/*
 * Split one 16xH full-width 1bpp glyph into two 8xH half-width glyphs.
 */
WASM_EXPORT uint32_t ntfont_split_full_to_half(
    uint32_t src_ptr,
    uint32_t height,
    uint32_t left_dst_ptr,
    uint32_t right_dst_ptr
) {
    const uint8_t *src;
    uint8_t *left;
    uint8_t *right;
    uint32_t y;

    if (src_ptr == 0u || height == 0u || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_ptr;
    left = (uint8_t *)(uintptr_t)left_dst_ptr;
    right = (uint8_t *)(uintptr_t)right_dst_ptr;

    for (y = 0u; y < height; y++) {
        if (left_dst_ptr != 0u) {
            left[y] = src[y * 2u];
        }
        if (right_dst_ptr != 0u) {
            right[y] = src[y * 2u + 1u];
        }
    }
    return height;
}

/*
 * Horizontally double an 8xH half-width 1bpp glyph into a 16xH full-width glyph.
 */
WASM_EXPORT uint32_t ntfont_stretch_half_to_full(
    uint32_t src_ptr,
    uint32_t height,
    uint32_t dst_ptr
) {
    const uint8_t *src;
    uint8_t *dst;
    uint32_t y;
    uint32_t bit;

    if (src_ptr == 0u || dst_ptr == 0u || height == 0u || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_ptr;
    dst = (uint8_t *)(uintptr_t)dst_ptr;

    for (y = 0u; y < height; y++) {
        uint8_t s = src[y];
        uint32_t out16 = 0u;
        for (bit = 0u; bit < 8u; bit++) {
            uint32_t v = (uint32_t)((s >> (7u - bit)) & 1u);
            out16 = (out16 << 2) | (v != 0u ? 3u : 0u);
        }
        dst[y * 2u] = (uint8_t)((out16 >> 8) & 0xFFu);
        dst[y * 2u + 1u] = (uint8_t)(out16 & 0xFFu);
    }
    return height * 2u;
}

/*
 * Blit a 1bpp source glyph into a 1bpp destination glyph at (x_off, y_off).
 * mode: 0 = copy, 1 = OR, 2 = XOR, 3 = AND.
 * Returns number of destination rows updated.
 */
WASM_EXPORT uint32_t ntfont_blit_glyph(
    uint32_t dst_ptr,
    uint32_t dst_w,
    uint32_t dst_h,
    uint32_t src_ptr,
    uint32_t src_w,
    uint32_t src_h,
    uint32_t x_off,
    uint32_t y_off,
    uint32_t mode
) {
    uint8_t *dst;
    const uint8_t *src;
    uint32_t dst_stride;
    uint32_t src_stride;
    uint32_t sy;
    uint32_t sx;
    uint32_t rows_touched = 0u;

    if (dst_ptr == 0u || src_ptr == 0u || dst_w == 0u || dst_h == 0u ||
        src_w == 0u || src_h == 0u) {
        return 0u;
    }
    if (dst_w > NTFONT_MAX_WIDTH || dst_h > NTFONT_MAX_HEIGHT ||
        src_w > NTFONT_MAX_WIDTH || src_h > NTFONT_MAX_HEIGHT) {
        return 0u;
    }

    dst = (uint8_t *)(uintptr_t)dst_ptr;
    src = (const uint8_t *)(uintptr_t)src_ptr;
    dst_stride = ntfont_row_stride(dst_w);
    src_stride = ntfont_row_stride(src_w);

    for (sy = 0u; sy < src_h; sy++) {
        uint32_t dy = y_off + sy;
        if (dy >= dst_h) {
            break;
        }
        const uint8_t *srow = src + (sy * src_stride);
        uint8_t *drow = dst + (dy * dst_stride);
        uint32_t touched = 0u;

        for (sx = 0u; sx < src_w; sx++) {
            uint32_t dx = x_off + sx;
            uint8_t sbit;
            uint8_t mask;
            if (dx >= dst_w) {
                break;
            }
            sbit = (uint8_t)((srow[sx >> 3] >> (7u - (sx & 7u))) & 1u);
            mask = (uint8_t)(0x80u >> (dx & 7u));
            if (mode == NTFONT_BLIT_COPY) {
                if (sbit != 0u) {
                    drow[dx >> 3] |= mask;
                } else {
                    drow[dx >> 3] &= (uint8_t)(~mask);
                }
            } else if (mode == NTFONT_BLIT_OR) {
                if (sbit != 0u) {
                    drow[dx >> 3] |= mask;
                }
            } else if (mode == NTFONT_BLIT_XOR) {
                if (sbit != 0u) {
                    drow[dx >> 3] ^= mask;
                }
            } else if (mode == NTFONT_BLIT_AND) {
                if (sbit == 0u) {
                    drow[dx >> 3] &= (uint8_t)(~mask);
                }
            }
            touched = 1u;
        }
        if (touched != 0u) {
            rows_touched++;
        }
    }
    return rows_touched;
}

/* ---- Invert and bold-dilation (OR row with row >> 1) helpers ---- */

WASM_EXPORT uint32_t ntfont_invert_glyph(
    uint32_t src_ptr,
    uint32_t width,
    uint32_t height,
    uint32_t dst_ptr
) {
    const uint8_t *src;
    uint8_t *dst;
    uint32_t stride;
    uint8_t tail;
    uint32_t y;
    uint32_t b;

    if (src_ptr == 0u || dst_ptr == 0u || width == 0u || height == 0u) {
        return 0u;
    }
    if (width > NTFONT_MAX_WIDTH || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }

    src = (const uint8_t *)(uintptr_t)src_ptr;
    dst = (uint8_t *)(uintptr_t)dst_ptr;
    stride = ntfont_row_stride(width);
    tail = nf_tail_mask(width);

    for (y = 0u; y < height; y++) {
        const uint8_t *srow = src + (y * stride);
        uint8_t *drow = dst + (y * stride);
        for (b = 0u; b < stride; b++) {
            uint8_t inv = (uint8_t)(~srow[b]);
            if (b == stride - 1u) {
                inv &= tail;
            }
            drow[b] = inv;
        }
    }
    return stride * height;
}

/*
 * Bold dilation: OR each scanline with itself shifted right by 1 bit.
 * Handles multi-byte DBCS rows by carrying bit 0 of byte[b] into bit 7 of byte[b+1].
 */
WASM_EXPORT uint32_t ntfont_bold_dilate_glyph(
    uint32_t src_ptr,
    uint32_t width,
    uint32_t height,
    uint32_t dst_ptr
) {
    const uint8_t *src;
    uint8_t *dst;
    uint32_t stride;
    uint8_t tail;
    uint32_t y;
    uint32_t b;

    if (src_ptr == 0u || dst_ptr == 0u || width == 0u || height == 0u) {
        return 0u;
    }
    if (width > NTFONT_MAX_WIDTH || height > NTFONT_MAX_HEIGHT) {
        return 0u;
    }

    src = (const uint8_t *)(uintptr_t)src_ptr;
    dst = (uint8_t *)(uintptr_t)dst_ptr;
    stride = ntfont_row_stride(width);
    tail = nf_tail_mask(width);

    for (y = 0u; y < height; y++) {
        const uint8_t *srow = src + (y * stride);
        uint8_t *drow = dst + (y * stride);
        uint8_t carry = 0u;
        for (b = 0u; b < stride; b++) {
            uint8_t cur = srow[b];
            uint8_t shifted = (uint8_t)((cur >> 1) | carry);
            uint8_t dilated = (uint8_t)(cur | shifted);
            carry = (uint8_t)((cur & 1u) << 7);
            if (b == stride - 1u) {
                dilated &= tail;
            }
            drow[b] = dilated;
        }
    }
    return stride * height;
}

/* ---- 64-slot font-cache LRU tracker ---- */

WASM_EXPORT void ntfont_cache_reset(void) {
    uint32_t i;
    for (i = 0u; i < NTFONT_CACHE_SLOTS; i++) {
        g_cache[i].codepage = 0u;
        g_cache[i].char_code = 0u;
        g_cache[i].last_used = 0u;
        g_cache[i].valid = 0u;
    }
    g_cache_clock = 0u;
    g_cache_hits = 0u;
    g_cache_misses = 0u;
    g_cache_evictions = 0u;
}

WASM_EXPORT uint32_t ntfont_cache_lookup(uint32_t codepage, uint32_t char_code) {
    uint32_t i;
    for (i = 0u; i < NTFONT_CACHE_SLOTS; i++) {
        if (g_cache[i].valid != 0u &&
            g_cache[i].codepage == codepage &&
            g_cache[i].char_code == char_code) {
            g_cache_clock++;
            g_cache[i].last_used = g_cache_clock;
            g_cache_hits++;
            return i;
        }
    }
    g_cache_misses++;
    return NTFONT_CACHE_MISS;
}

WASM_EXPORT uint32_t ntfont_cache_insert(uint32_t codepage, uint32_t char_code) {
    uint32_t i;
    uint32_t victim = 0u;
    uint32_t oldest_tick = 0xFFFFFFFFu;
    uint32_t found_free = 0u;

    for (i = 0u; i < NTFONT_CACHE_SLOTS; i++) {
        if (g_cache[i].valid != 0u &&
            g_cache[i].codepage == codepage &&
            g_cache[i].char_code == char_code) {
            g_cache_clock++;
            g_cache[i].last_used = g_cache_clock;
            g_cache_hits++;
            return i;
        }
    }

    for (i = 0u; i < NTFONT_CACHE_SLOTS; i++) {
        if (g_cache[i].valid == 0u) {
            victim = i;
            found_free = 1u;
            break;
        }
        if (g_cache[i].last_used < oldest_tick) {
            oldest_tick = g_cache[i].last_used;
            victim = i;
        }
    }

    if (found_free == 0u) {
        g_cache_evictions++;
    }

    g_cache_clock++;
    g_cache[victim].codepage = codepage;
    g_cache[victim].char_code = char_code;
    g_cache[victim].last_used = g_cache_clock;
    g_cache[victim].valid = 1u;
    return victim;
}

/*
 * Combined lookup-or-insert.
 * Returns (0x80000000 | slot) on cache hit, or slot on miss+insert.
 */
WASM_EXPORT uint32_t ntfont_cache_access(uint32_t codepage, uint32_t char_code) {
    uint32_t i;
    for (i = 0u; i < NTFONT_CACHE_SLOTS; i++) {
        if (g_cache[i].valid != 0u &&
            g_cache[i].codepage == codepage &&
            g_cache[i].char_code == char_code) {
            g_cache_clock++;
            g_cache[i].last_used = g_cache_clock;
            g_cache_hits++;
            return NTFONT_CACHE_HIT_FLAG | i;
        }
    }
    g_cache_misses++;
    return ntfont_cache_insert(codepage, char_code);
}

WASM_EXPORT uint32_t ntfont_cache_get_hits(void) {
    return g_cache_hits;
}

WASM_EXPORT uint32_t ntfont_cache_get_misses(void) {
    return g_cache_misses;
}

WASM_EXPORT uint32_t ntfont_cache_get_evictions(void) {
    return g_cache_evictions;
}

WASM_EXPORT uint32_t ntfont_cache_get_capacity(void) {
    return NTFONT_CACHE_SLOTS;
}

WASM_EXPORT uint32_t ntfont_cache_get_used_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < NTFONT_CACHE_SLOTS; i++) {
        if (g_cache[i].valid != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t ntfont_cache_get_slot_codepage(uint32_t slot) {
    if (slot >= NTFONT_CACHE_SLOTS) {
        return 0u;
    }
    return g_cache[slot].codepage;
}

WASM_EXPORT uint32_t ntfont_cache_get_slot_char(uint32_t slot) {
    if (slot >= NTFONT_CACHE_SLOTS) {
        return 0u;
    }
    return g_cache[slot].char_code;
}

WASM_EXPORT uint32_t ntfont_cache_get_slot_valid(uint32_t slot) {
    if (slot >= NTFONT_CACHE_SLOTS) {
        return 0u;
    }
    return (uint32_t)g_cache[slot].valid;
}

WASM_EXPORT uint32_t ntfont_cache_get_slot_lru_tick(uint32_t slot) {
    if (slot >= NTFONT_CACHE_SLOTS) {
        return 0u;
    }
    return g_cache[slot].last_used;
}
