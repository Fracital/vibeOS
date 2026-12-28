/*
 * Modern Windows BMP/DIB and ICO/CUR container and codec core
 * for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - windowscodecs.dll (WIC BMP / ICO decoder and encoder core)
 *   - user32.dll (LoadImage / LookupIconIdFromDirectory / cursor hotspots)
 *
 * Specifications:
 *   - Microsoft Win32 GDI Bitmap Reference (wingdi.h):
 *       BITMAPFILEHEADER (14 bytes), BITMAPINFOHEADER (40 bytes),
 *       BITMAPV4HEADER (108 bytes), BITMAPV5HEADER (124 bytes),
 *       BI_RGB (0), BI_RLE8 (1), BI_RLE4 (2), BI_BITFIELDS (3),
 *       BI_ALPHABITFIELDS (6).
 *   - Microsoft Icons & Cursors container format:
 *       ICONDIR (6 bytes), ICONDIRENTRY (16 bytes),
 *       ICO type 1, CUR type 2 (wPlanes = hotspot X, wBitCount = hotspot Y),
 *       DIB XOR + 1-bpp AND mask payloads, and embedded PNG signature check.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define BMP_OK                  0
#define BMP_ERR_INVALID        -1
#define BMP_ERR_BUFFER_SMALL   -2
#define BMP_ERR_BAD_SIG        -3
#define BMP_ERR_TRUNCATED      -4
#define BMP_ERR_BAD_HEADER     -5
#define BMP_ERR_BAD_DIM        -6
#define BMP_ERR_BAD_BPP        -7
#define BMP_ERR_BAD_COMP       -8
#define BMP_ERR_BAD_PLANES     -9
#define BMP_ERR_BAD_MASK       -10
#define BMP_ERR_BAD_OFFSET     -11
#define BMP_ERR_BAD_RLE        -12
#define BMP_ERR_OVERFLOW       -13
#define BMP_ERR_BAD_INDEX      -14
#define BMP_ERR_UNSUPPORTED    -15
#define BMP_ERR_NOT_PARSED     -16

/* ---- Format constants ---- */

#define BMP_FILE_SIG            0x4D42u /* "BM" little-endian */
#define BMP_FILE_HEADER_SIZE    14u
#define BMP_INFO_HEADER_SIZE    40u
#define BMP_V4_HEADER_SIZE      108u
#define BMP_V5_HEADER_SIZE      124u

#define BMP_BI_RGB              0u
#define BMP_BI_RLE8             1u
#define BMP_BI_RLE4             2u
#define BMP_BI_BITFIELDS        3u
#define BMP_BI_ALPHABITFIELDS   6u

#define BMP_ICO_HEADER_SIZE     6u
#define BMP_ICO_ENTRY_SIZE      16u
#define BMP_ICO_TYPE_ICON       1u
#define BMP_ICO_TYPE_CURSOR     2u
#define BMP_ICO_MAX_ENTRIES     64u

#define BMP_MAX_DIM             16384u
#define BMP_MAX_COLORS          256u
#define BMP_SCRATCH_IN_CAP      65536u
#define BMP_SCRATCH_OUT_CAP     262144u

/* ---- Parsed structures ---- */

typedef struct {
    WORD  bf_type;
    DWORD bf_size;
    WORD  bf_reserved1;
    WORD  bf_reserved2;
    DWORD bf_off_bits;
    BYTE  valid;
} BmpFileHeader;

typedef struct {
    DWORD header_size;
    DWORD width;
    DWORD height;
    LONG  raw_height;
    BYTE  top_down;
    WORD  planes;
    WORD  bit_count;
    DWORD compression;
    DWORD size_image;
    LONG  x_pels_per_meter;
    LONG  y_pels_per_meter;
    DWORD clr_used;
    DWORD clr_important;
    DWORD red_mask;
    DWORD green_mask;
    DWORD blue_mask;
    DWORD alpha_mask;
    DWORD cs_type;
    DWORD v5_intent;
    DWORD v5_profile_data;
    DWORD v5_profile_size;
    DWORD stride;
    DWORD palette_offset;
    DWORD palette_entries;
    DWORD pixel_offset;
    BYTE  is_v4_or_v5;
    BYTE  has_alpha_mask;
    BYTE  valid;
} BmpInfo;

typedef struct {
    DWORD width;
    DWORD height;
    DWORD color_count;
    WORD  planes;
    WORD  bit_count;
    WORD  hotspot_x;
    WORD  hotspot_y;
    DWORD bytes_in_res;
    DWORD image_offset;
    BYTE  is_png;
} BmpIcoEntry;

typedef struct {
    WORD        type;
    WORD        count;
    DWORD       src_len;
    BYTE        valid;
    BmpIcoEntry entries[BMP_ICO_MAX_ENTRIES];
} BmpIcoDir;

/* ---- Static state and buffers (zero heap, zero imports) ---- */

static const BYTE g_png_sig[8] = {
    0x89u, 0x50u, 0x4Eu, 0x47u, 0x0Du, 0x0Au, 0x1Au, 0x0Au
};

static BmpFileHeader g_file_hdr;
static BmpInfo       g_info;
static BmpIcoDir     g_ico;
static DWORD         g_palette_rgba[BMP_MAX_COLORS];
static DWORD         g_last_error = 0u;

/* Reusable linear-memory buffers exposed to JS hosts */
static BYTE g_in_buf[BMP_SCRATCH_IN_CAP];
static BYTE g_out_buf[BMP_SCRATCH_OUT_CAP];

/* ---- Freestanding memory helpers (avoid clang libc calls) ---- */

INTERNAL void bmp_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0u) {
        *p++ = 0u;
        n--;
    }
}

INTERNAL void bmp_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0u) {
        *d++ = *s++;
        n--;
    }
}

/* ---- Little-endian read/write helpers ---- */

INTERNAL WORD rd_u16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_u32(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL LONG rd_i32(const BYTE *p) {
    return (LONG)rd_u32(p);
}

INTERNAL void wr_u16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_i32(BYTE *p, LONG v) {
    wr_u32(p, (DWORD)v);
}

/* ---- Overflow-safe arithmetic ---- */

INTERNAL int mul_u32(DWORD a, DWORD b, DWORD *out) {
    uint64_t p = (uint64_t)a * (uint64_t)b;
    if (p > 0xFFFFFFFFu) {
        return 0;
    }
    *out = (DWORD)p;
    return 1;
}

INTERNAL int add_u32(DWORD a, DWORD b, DWORD *out) {
    if (b > 0xFFFFFFFFu - a) {
        return 0;
    }
    *out = a + b;
    return 1;
}

/* ---- Mask analysis and channel scaling ---- */

INTERNAL int analyze_mask(DWORD mask, DWORD *shift_out, DWORD *bits_out) {
    DWORD shift = 0u;
    DWORD bits = 0u;
    DWORD m = mask;
    if (mask == 0u) {
        *shift_out = 0u;
        *bits_out = 0u;
        return 1;
    }
    while ((m & 1u) == 0u) {
        m >>= 1;
        shift++;
    }
    while ((m & 1u) != 0u) {
        m >>= 1;
        bits++;
    }
    /* Reject non-contiguous masks */
    if (m != 0u) {
        return 0;
    }
    *shift_out = shift;
    *bits_out = bits;
    return 1;
}

INTERNAL BYTE scale_channel(DWORD pixel, DWORD mask, DWORD shift, DWORD bits) {
    DWORD val;
    DWORD max_val;
    if (mask == 0u || bits == 0u) {
        return 0u;
    }
    val = (pixel & mask) >> shift;
    if (bits >= 8u) {
        return (BYTE)(val >> (bits - 8u));
    }
    max_val = (1u << bits) - 1u;
    return (BYTE)((val * 255u + (max_val >> 1)) / max_val);
}

INTERNAL int is_png_signature(const BYTE *buf, DWORD len) {
    DWORD i;
    if (len < 8u) {
        return 0;
    }
    for (i = 0u; i < 8u; i++) {
        if (buf[i] != g_png_sig[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int set_err(int code) {
    g_last_error = (DWORD)code;
    return code;
}

INTERNAL DWORD calc_row_stride_internal(DWORD width, DWORD bpp, DWORD *out_stride) {
    DWORD bits;
    DWORD padded;
    if (!mul_u32(width, bpp, &bits)) {
        return 0u;
    }
    if (!add_u32(bits, 31u, &padded)) {
        return 0u;
    }
    *out_stride = (padded >> 5) << 2;
    return 1u;
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT BYTE *bmp_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD bmp_get_in_cap(void) {
    return BMP_SCRATCH_IN_CAP;
}

WASM_EXPORT BYTE *bmp_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD bmp_get_out_cap(void) {
    return BMP_SCRATCH_OUT_CAP;
}

WASM_EXPORT LONG bmp_get_last_error(void) {
    return (LONG)g_last_error;
}

WASM_EXPORT void bmp_reset(void) {
    bmp_zero(&g_file_hdr, sizeof(g_file_hdr));
    bmp_zero(&g_info, sizeof(g_info));
    bmp_zero(&g_ico, sizeof(g_ico));
    bmp_zero(g_palette_rgba, sizeof(g_palette_rgba));
    g_last_error = 0u;
}

/* ---- Stride and size helpers ---- */

WASM_EXPORT LONG bmp_calc_row_stride(DWORD width, DWORD bpp) {
    DWORD stride = 0u;
    if (width == 0u || width > BMP_MAX_DIM) {
        return set_err(BMP_ERR_BAD_DIM);
    }
    if (bpp != 1u && bpp != 4u && bpp != 8u && bpp != 16u && bpp != 24u && bpp != 32u) {
        return set_err(BMP_ERR_BAD_BPP);
    }
    if (!calc_row_stride_internal(width, bpp, &stride)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    return (LONG)stride;
}

WASM_EXPORT LONG bmp_encode_size(DWORD width, DWORD height, DWORD bpp) {
    DWORD stride = 0u;
    DWORD pix_bytes = 0u;
    DWORD total = 0u;
    if (width == 0u || height == 0u || width > BMP_MAX_DIM || height > BMP_MAX_DIM) {
        return set_err(BMP_ERR_BAD_DIM);
    }
    if (bpp != 24u && bpp != 32u) {
        return set_err(BMP_ERR_BAD_BPP);
    }
    if (!calc_row_stride_internal(width, bpp, &stride)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (!mul_u32(stride, height, &pix_bytes)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (!add_u32(BMP_FILE_HEADER_SIZE + BMP_INFO_HEADER_SIZE, pix_bytes, &total)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    return (LONG)total;
}

/* ---- Header parsing ---- */

WASM_EXPORT LONG bmp_parse_file_header(const BYTE *data, DWORD len) {
    WORD bf_type;
    if (data == NULL || len < BMP_FILE_HEADER_SIZE) {
        return set_err(BMP_ERR_TRUNCATED);
    }
    bf_type = rd_u16(data + 0);
    if (bf_type != BMP_FILE_SIG) {
        return set_err(BMP_ERR_BAD_SIG);
    }
    g_file_hdr.bf_type = bf_type;
    g_file_hdr.bf_size = rd_u32(data + 2);
    g_file_hdr.bf_reserved1 = rd_u16(data + 6);
    g_file_hdr.bf_reserved2 = rd_u16(data + 8);
    g_file_hdr.bf_off_bits = rd_u32(data + 10);
    g_file_hdr.valid = 1u;
    if (g_file_hdr.bf_off_bits < BMP_FILE_HEADER_SIZE) {
        return set_err(BMP_ERR_BAD_OFFSET);
    }
    return set_err(BMP_OK);
}

INTERNAL LONG parse_dib_header_internal(
    const BYTE *data,
    DWORD len,
    DWORD dib_offset,
    DWORD override_pixel_offset,
    DWORD force_height
) {
    DWORD hdr_size;
    LONG raw_w;
    LONG raw_h;
    DWORD width;
    DWORD height;
    WORD planes;
    WORD bpp;
    DWORD comp;
    DWORD clr_used;
    DWORD mask_offset;
    DWORD mask_count = 0u;
    DWORD pal_offset;
    DWORD pal_entries = 0u;
    DWORD pal_bytes = 0u;
    DWORD stride = 0u;
    DWORD r_mask = 0u, g_mask = 0u, b_mask = 0u, a_mask = 0u;
    DWORD rs = 0u, rb = 0u, gs = 0u, gb = 0u, bs = 0u, bb = 0u, as = 0u, ab = 0u;
    DWORD i;
    const BYTE *dib;

    if (data == NULL || dib_offset >= len || (len - dib_offset) < BMP_INFO_HEADER_SIZE) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    dib = data + dib_offset;
    hdr_size = rd_u32(dib + 0);
    if (hdr_size != BMP_INFO_HEADER_SIZE &&
        hdr_size != BMP_V4_HEADER_SIZE &&
        hdr_size != BMP_V5_HEADER_SIZE) {
        return set_err(BMP_ERR_BAD_HEADER);
    }
    if ((len - dib_offset) < hdr_size) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    raw_w = rd_i32(dib + 4);
    raw_h = rd_i32(dib + 8);
    if (raw_w <= 0 || raw_h == 0 || raw_h == (-2147483647 - 1)) {
        return set_err(BMP_ERR_BAD_DIM);
    }
    width = (DWORD)raw_w;
    height = (raw_h < 0) ? (DWORD)(-raw_h) : (DWORD)raw_h;
    if (force_height != 0u) {
        height = force_height;
    }
    if (width == 0u || height == 0u || width > BMP_MAX_DIM || height > BMP_MAX_DIM) {
        return set_err(BMP_ERR_BAD_DIM);
    }

    planes = rd_u16(dib + 12);
    if (planes != 1u) {
        return set_err(BMP_ERR_BAD_PLANES);
    }

    bpp = rd_u16(dib + 14);
    if (bpp != 1u && bpp != 4u && bpp != 8u && bpp != 16u && bpp != 24u && bpp != 32u) {
        return set_err(BMP_ERR_BAD_BPP);
    }

    comp = rd_u32(dib + 16);
    if (comp != BMP_BI_RGB &&
        comp != BMP_BI_RLE8 &&
        comp != BMP_BI_RLE4 &&
        comp != BMP_BI_BITFIELDS &&
        comp != BMP_BI_ALPHABITFIELDS) {
        return set_err(BMP_ERR_BAD_COMP);
    }
    if (comp == BMP_BI_RLE8 && (bpp != 8u || raw_h < 0)) {
        return set_err(BMP_ERR_BAD_COMP);
    }
    if (comp == BMP_BI_RLE4 && (bpp != 4u || raw_h < 0)) {
        return set_err(BMP_ERR_BAD_COMP);
    }
    if ((comp == BMP_BI_BITFIELDS || comp == BMP_BI_ALPHABITFIELDS) &&
        (bpp != 16u && bpp != 32u)) {
        return set_err(BMP_ERR_BAD_COMP);
    }

    if (!calc_row_stride_internal(width, (DWORD)bpp, &stride)) {
        return set_err(BMP_ERR_OVERFLOW);
    }

    bmp_zero(&g_info, sizeof(g_info));
    g_info.header_size = hdr_size;
    g_info.width = width;
    g_info.height = height;
    g_info.raw_height = raw_h;
    g_info.top_down = (raw_h < 0) ? 1u : 0u;
    g_info.planes = planes;
    g_info.bit_count = bpp;
    g_info.compression = comp;
    g_info.size_image = rd_u32(dib + 20);
    g_info.x_pels_per_meter = rd_i32(dib + 24);
    g_info.y_pels_per_meter = rd_i32(dib + 28);
    clr_used = rd_u32(dib + 32);
    g_info.clr_used = clr_used;
    g_info.clr_important = rd_u32(dib + 36);
    g_info.stride = stride;
    g_info.is_v4_or_v5 = (hdr_size >= BMP_V4_HEADER_SIZE) ? 1u : 0u;

    if (!add_u32(dib_offset, hdr_size, &mask_offset)) {
        return set_err(BMP_ERR_OVERFLOW);
    }

    if (hdr_size >= BMP_V4_HEADER_SIZE) {
        r_mask = rd_u32(dib + 40);
        g_mask = rd_u32(dib + 44);
        b_mask = rd_u32(dib + 48);
        a_mask = rd_u32(dib + 52);
        g_info.cs_type = rd_u32(dib + 56);
        if (hdr_size >= BMP_V5_HEADER_SIZE) {
            g_info.v5_intent = rd_u32(dib + 108);
            g_info.v5_profile_data = rd_u32(dib + 112);
            g_info.v5_profile_size = rd_u32(dib + 116);
        }
    }

    if (comp == BMP_BI_BITFIELDS || comp == BMP_BI_ALPHABITFIELDS) {
        if (hdr_size == BMP_INFO_HEADER_SIZE) {
            mask_count = (comp == BMP_BI_ALPHABITFIELDS) ? 4u : 3u;
            if ((len - mask_offset) < mask_count * 4u) {
                return set_err(BMP_ERR_TRUNCATED);
            }
            r_mask = rd_u32(data + mask_offset + 0);
            g_mask = rd_u32(data + mask_offset + 4);
            b_mask = rd_u32(data + mask_offset + 8);
            a_mask = (mask_count == 4u) ? rd_u32(data + mask_offset + 12) : 0u;
        }
        if (r_mask == 0u && g_mask == 0u && b_mask == 0u) {
            return set_err(BMP_ERR_BAD_MASK);
        }
        if ((r_mask & g_mask) != 0u || (r_mask & b_mask) != 0u || (g_mask & b_mask) != 0u) {
            return set_err(BMP_ERR_BAD_MASK);
        }
        if ((a_mask & (r_mask | g_mask | b_mask)) != 0u) {
            return set_err(BMP_ERR_BAD_MASK);
        }
        if (!analyze_mask(r_mask, &rs, &rb) ||
            !analyze_mask(g_mask, &gs, &gb) ||
            !analyze_mask(b_mask, &bs, &bb) ||
            !analyze_mask(a_mask, &as, &ab)) {
            return set_err(BMP_ERR_BAD_MASK);
        }
    } else if (comp == BMP_BI_RGB) {
        if (bpp == 16u) {
            r_mask = 0x7C00u;
            g_mask = 0x03E0u;
            b_mask = 0x001Fu;
            a_mask = 0u;
        } else if (bpp == 32u) {
            r_mask = 0x00FF0000u;
            g_mask = 0x0000FF00u;
            b_mask = 0x000000FFu;
            if (hdr_size == BMP_INFO_HEADER_SIZE) {
                a_mask = 0u;
            }
        }
    }

    g_info.red_mask = r_mask;
    g_info.green_mask = g_mask;
    g_info.blue_mask = b_mask;
    g_info.alpha_mask = a_mask;
    g_info.has_alpha_mask = (a_mask != 0u) ? 1u : 0u;

    if (!add_u32(mask_offset, mask_count * 4u, &pal_offset)) {
        return set_err(BMP_ERR_OVERFLOW);
    }

    if (bpp <= 8u) {
        DWORD max_pal = 1u << bpp;
        pal_entries = (clr_used != 0u) ? clr_used : max_pal;
        if (pal_entries > BMP_MAX_COLORS) {
            return set_err(BMP_ERR_BAD_HEADER);
        }
        if (!mul_u32(pal_entries, 4u, &pal_bytes)) {
            return set_err(BMP_ERR_OVERFLOW);
        }
        if (pal_offset > len || (len - pal_offset) < pal_bytes) {
            return set_err(BMP_ERR_TRUNCATED);
        }
        bmp_zero(g_palette_rgba, sizeof(g_palette_rgba));
        for (i = 0u; i < pal_entries; i++) {
            const BYTE *pe = data + pal_offset + i * 4u;
            BYTE b = pe[0];
            BYTE g = pe[1];
            BYTE r = pe[2];
            /* Pack RGBA as R in byte 0, G in byte 1, B in byte 2, A=255 in byte 3 */
            g_palette_rgba[i] =
                ((DWORD)r) |
                ((DWORD)g << 8) |
                ((DWORD)b << 16) |
                0xFF000000u;
        }
    } else if (clr_used != 0u) {
        if (clr_used > BMP_MAX_COLORS) {
            return set_err(BMP_ERR_BAD_HEADER);
        }
        pal_entries = clr_used;
        if (!mul_u32(pal_entries, 4u, &pal_bytes)) {
            return set_err(BMP_ERR_OVERFLOW);
        }
    }

    g_info.palette_offset = pal_offset;
    g_info.palette_entries = pal_entries;

    if (override_pixel_offset != 0u) {
        if (override_pixel_offset > len) {
            return set_err(BMP_ERR_BAD_OFFSET);
        }
        g_info.pixel_offset = override_pixel_offset;
    } else {
        DWORD pix_off = 0u;
        if (!add_u32(pal_offset, pal_bytes, &pix_off)) {
            return set_err(BMP_ERR_OVERFLOW);
        }
        if (pix_off > len) {
            return set_err(BMP_ERR_TRUNCATED);
        }
        g_info.pixel_offset = pix_off;
    }

    g_info.valid = 1u;
    return set_err(BMP_OK);
}

WASM_EXPORT LONG bmp_parse_info(const BYTE *data, DWORD len) {
    LONG rc = bmp_parse_file_header(data, len);
    if (rc != BMP_OK) {
        return rc;
    }
    return parse_dib_header_internal(
        data, len, BMP_FILE_HEADER_SIZE, g_file_hdr.bf_off_bits, 0u
    );
}

WASM_EXPORT LONG bmp_parse_dib(const BYTE *data, DWORD len, DWORD dib_offset) {
    bmp_zero(&g_file_hdr, sizeof(g_file_hdr));
    return parse_dib_header_internal(data, len, dib_offset, 0u, 0u);
}

/* ---- Info getters ---- */

WASM_EXPORT DWORD bmp_info_width(void)            { return g_info.valid ? g_info.width : 0u; }
WASM_EXPORT DWORD bmp_info_height(void)           { return g_info.valid ? g_info.height : 0u; }
WASM_EXPORT LONG  bmp_info_raw_height(void)       { return g_info.valid ? g_info.raw_height : 0; }
WASM_EXPORT DWORD bmp_info_top_down(void)         { return g_info.valid ? (DWORD)g_info.top_down : 0u; }
WASM_EXPORT DWORD bmp_info_header_size(void)      { return g_info.valid ? g_info.header_size : 0u; }
WASM_EXPORT DWORD bmp_info_bpp(void)              { return g_info.valid ? (DWORD)g_info.bit_count : 0u; }
WASM_EXPORT DWORD bmp_info_compression(void)      { return g_info.valid ? g_info.compression : 0u; }
WASM_EXPORT DWORD bmp_info_stride(void)           { return g_info.valid ? g_info.stride : 0u; }
WASM_EXPORT DWORD bmp_info_pixel_offset(void)     { return g_info.valid ? g_info.pixel_offset : 0u; }
WASM_EXPORT DWORD bmp_info_palette_entries(void)  { return g_info.valid ? g_info.palette_entries : 0u; }
WASM_EXPORT DWORD bmp_info_red_mask(void)         { return g_info.valid ? g_info.red_mask : 0u; }
WASM_EXPORT DWORD bmp_info_green_mask(void)       { return g_info.valid ? g_info.green_mask : 0u; }
WASM_EXPORT DWORD bmp_info_blue_mask(void)        { return g_info.valid ? g_info.blue_mask : 0u; }
WASM_EXPORT DWORD bmp_info_alpha_mask(void)       { return g_info.valid ? g_info.alpha_mask : 0u; }
WASM_EXPORT DWORD bmp_info_has_alpha_mask(void)   { return g_info.valid ? (DWORD)g_info.has_alpha_mask : 0u; }
WASM_EXPORT DWORD bmp_info_cs_type(void)          { return g_info.valid ? g_info.cs_type : 0u; }
WASM_EXPORT DWORD bmp_info_v5_intent(void)        { return g_info.valid ? g_info.v5_intent : 0u; }
WASM_EXPORT DWORD bmp_info_size_image(void)       { return g_info.valid ? g_info.size_image : 0u; }
WASM_EXPORT DWORD bmp_file_size(void)             { return g_file_hdr.valid ? g_file_hdr.bf_size : 0u; }
WASM_EXPORT DWORD bmp_file_off_bits(void)         { return g_file_hdr.valid ? g_file_hdr.bf_off_bits : 0u; }

/* ---- Pixel writing helpers ---- */

INTERNAL void put_rgba(BYTE *out, DWORD w, DWORD x, DWORD y, DWORD rgba) {
    BYTE *p = out + ((size_t)y * (size_t)w + (size_t)x) * 4u;
    p[0] = (BYTE)(rgba & 0xFFu);
    p[1] = (BYTE)((rgba >> 8) & 0xFFu);
    p[2] = (BYTE)((rgba >> 16) & 0xFFu);
    p[3] = (BYTE)((rgba >> 24) & 0xFFu);
}

INTERNAL DWORD palette_lookup(DWORD idx) {
    if (idx < g_info.palette_entries && idx < BMP_MAX_COLORS) {
        return g_palette_rgba[idx];
    }
    return 0xFF000000u;
}

/* ---- RLE8 / RLE4 decoders ---- */

INTERNAL LONG decode_rle8(const BYTE *src, DWORD src_len, BYTE *out, DWORD w, DWORD h) {
    DWORD pos = 0u;
    DWORD x = 0u;
    DWORD y = 0u; /* bottom-up row index in source stream */

    bmp_zero(out, (size_t)w * (size_t)h * 4u);

    while (pos < src_len) {
        BYTE count;
        BYTE val;
        if ((src_len - pos) < 2u) {
            return set_err(BMP_ERR_BAD_RLE);
        }
        count = src[pos++];
        val = src[pos++];

        if (count > 0u) {
            DWORD rgba = palette_lookup((DWORD)val);
            DWORD i;
            if (y >= h) {
                return set_err(BMP_ERR_BAD_RLE);
            }
            for (i = 0u; i < (DWORD)count; i++) {
                if (x < w) {
                    DWORD dst_y = (h - 1u) - y;
                    put_rgba(out, w, x, dst_y, rgba);
                }
                x++;
            }
        } else {
            if (val == 0u) {
                /* End of scanline */
                x = 0u;
                y++;
            } else if (val == 1u) {
                /* End of bitmap */
                return (LONG)(w * h * 4u);
            } else if (val == 2u) {
                /* Delta jump */
                BYTE dx;
                BYTE dy;
                if ((src_len - pos) < 2u) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
                dx = src[pos++];
                dy = src[pos++];
                x += (DWORD)dx;
                y += (DWORD)dy;
                if (x > w || y > h) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
            } else {
                /* Absolute mode: val literal palette indices, padded to word boundary */
                DWORD n = (DWORD)val;
                DWORD i;
                if ((src_len - pos) < n) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
                if (y >= h) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
                for (i = 0u; i < n; i++) {
                    BYTE idx = src[pos++];
                    if (x < w) {
                        DWORD dst_y = (h - 1u) - y;
                        put_rgba(out, w, x, dst_y, palette_lookup((DWORD)idx));
                    }
                    x++;
                }
                if ((n & 1u) != 0u) {
                    if (pos >= src_len) {
                        return set_err(BMP_ERR_BAD_RLE);
                    }
                    pos++;
                }
            }
        }
    }

    return (LONG)(w * h * 4u);
}

INTERNAL LONG decode_rle4(const BYTE *src, DWORD src_len, BYTE *out, DWORD w, DWORD h) {
    DWORD pos = 0u;
    DWORD x = 0u;
    DWORD y = 0u;

    bmp_zero(out, (size_t)w * (size_t)h * 4u);

    while (pos < src_len) {
        BYTE count;
        BYTE val;
        if ((src_len - pos) < 2u) {
            return set_err(BMP_ERR_BAD_RLE);
        }
        count = src[pos++];
        val = src[pos++];

        if (count > 0u) {
            DWORD c0 = palette_lookup((DWORD)((val >> 4) & 0x0Fu));
            DWORD c1 = palette_lookup((DWORD)(val & 0x0Fu));
            DWORD i;
            if (y >= h) {
                return set_err(BMP_ERR_BAD_RLE);
            }
            for (i = 0u; i < (DWORD)count; i++) {
                if (x < w) {
                    DWORD dst_y = (h - 1u) - y;
                    put_rgba(out, w, x, dst_y, ((i & 1u) == 0u) ? c0 : c1);
                }
                x++;
            }
        } else {
            if (val == 0u) {
                x = 0u;
                y++;
            } else if (val == 1u) {
                return (LONG)(w * h * 4u);
            } else if (val == 2u) {
                BYTE dx;
                BYTE dy;
                if ((src_len - pos) < 2u) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
                dx = src[pos++];
                dy = src[pos++];
                x += (DWORD)dx;
                y += (DWORD)dy;
                if (x > w || y > h) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
            } else {
                DWORD n = (DWORD)val;
                DWORD byte_count = (n + 1u) >> 1;
                DWORD i;
                if ((src_len - pos) < byte_count) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
                if (y >= h) {
                    return set_err(BMP_ERR_BAD_RLE);
                }
                for (i = 0u; i < n; i++) {
                    BYTE b = src[pos + (i >> 1)];
                    BYTE idx = ((i & 1u) == 0u) ? (BYTE)((b >> 4) & 0x0Fu) : (BYTE)(b & 0x0Fu);
                    if (x < w) {
                        DWORD dst_y = (h - 1u) - y;
                        put_rgba(out, w, x, dst_y, palette_lookup((DWORD)idx));
                    }
                    x++;
                }
                pos += byte_count;
                if ((byte_count & 1u) != 0u) {
                    if (pos >= src_len) {
                        return set_err(BMP_ERR_BAD_RLE);
                    }
                    pos++;
                }
            }
        }
    }

    return (LONG)(w * h * 4u);
}

/* ---- Core pixel decoder using already-parsed g_info ---- */

INTERNAL LONG decode_pixels_internal(
    const BYTE *data,
    DWORD len,
    BYTE *out_rgba,
    DWORD out_cap
) {
    DWORD w = g_info.width;
    DWORD h = g_info.height;
    DWORD bpp = (DWORD)g_info.bit_count;
    DWORD comp = g_info.compression;
    DWORD stride = g_info.stride;
    DWORD pix_off = g_info.pixel_offset;
    DWORD out_needed;
    DWORD tmp;
    DWORD rs = 0u, rb = 0u, gs = 0u, gb = 0u, bs = 0u, bb = 0u, as = 0u, ab = 0u;
    DWORD y;
    DWORD x;

    if (!g_info.valid) {
        return set_err(BMP_ERR_NOT_PARSED);
    }
    if (out_rgba == NULL) {
        return set_err(BMP_ERR_INVALID);
    }
    if (!mul_u32(w, h, &tmp) || !mul_u32(tmp, 4u, &out_needed)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (out_cap < out_needed) {
        return set_err(BMP_ERR_BUFFER_SMALL);
    }
    if (pix_off > len) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    if (comp == BMP_BI_RLE8) {
        return set_err(decode_rle8(data + pix_off, len - pix_off, out_rgba, w, h));
    }
    if (comp == BMP_BI_RLE4) {
        return set_err(decode_rle4(data + pix_off, len - pix_off, out_rgba, w, h));
    }

    /* Uncompressed / bitfields: verify pixel array size */
    if (!mul_u32(stride, h, &tmp)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if ((len - pix_off) < tmp) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    if (bpp == 16u || bpp == 32u) {
        analyze_mask(g_info.red_mask, &rs, &rb);
        analyze_mask(g_info.green_mask, &gs, &gb);
        analyze_mask(g_info.blue_mask, &bs, &bb);
        analyze_mask(g_info.alpha_mask, &as, &ab);
    }

    for (y = 0u; y < h; y++) {
        DWORD src_y = g_info.top_down ? y : (h - 1u - y);
        const BYTE *row = data + pix_off + (size_t)src_y * (size_t)stride;
        BYTE *dst = out_rgba + (size_t)y * (size_t)w * 4u;

        if (bpp == 1u) {
            for (x = 0u; x < w; x++) {
                BYTE b = row[x >> 3];
                DWORD idx = (DWORD)((b >> (7u - (x & 7u))) & 1u);
                DWORD rgba = palette_lookup(idx);
                dst[x * 4u + 0u] = (BYTE)(rgba & 0xFFu);
                dst[x * 4u + 1u] = (BYTE)((rgba >> 8) & 0xFFu);
                dst[x * 4u + 2u] = (BYTE)((rgba >> 16) & 0xFFu);
                dst[x * 4u + 3u] = 255u;
            }
        } else if (bpp == 4u) {
            for (x = 0u; x < w; x++) {
                BYTE b = row[x >> 1];
                DWORD idx = ((x & 1u) == 0u) ? (DWORD)((b >> 4) & 0x0Fu) : (DWORD)(b & 0x0Fu);
                DWORD rgba = palette_lookup(idx);
                dst[x * 4u + 0u] = (BYTE)(rgba & 0xFFu);
                dst[x * 4u + 1u] = (BYTE)((rgba >> 8) & 0xFFu);
                dst[x * 4u + 2u] = (BYTE)((rgba >> 16) & 0xFFu);
                dst[x * 4u + 3u] = 255u;
            }
        } else if (bpp == 8u) {
            for (x = 0u; x < w; x++) {
                DWORD rgba = palette_lookup((DWORD)row[x]);
                dst[x * 4u + 0u] = (BYTE)(rgba & 0xFFu);
                dst[x * 4u + 1u] = (BYTE)((rgba >> 8) & 0xFFu);
                dst[x * 4u + 2u] = (BYTE)((rgba >> 16) & 0xFFu);
                dst[x * 4u + 3u] = 255u;
            }
        } else if (bpp == 16u) {
            for (x = 0u; x < w; x++) {
                DWORD px = (DWORD)rd_u16(row + x * 2u);
                dst[x * 4u + 0u] = scale_channel(px, g_info.red_mask, rs, rb);
                dst[x * 4u + 1u] = scale_channel(px, g_info.green_mask, gs, gb);
                dst[x * 4u + 2u] = scale_channel(px, g_info.blue_mask, bs, bb);
                dst[x * 4u + 3u] = g_info.has_alpha_mask
                    ? scale_channel(px, g_info.alpha_mask, as, ab)
                    : 255u;
            }
        } else if (bpp == 24u) {
            for (x = 0u; x < w; x++) {
                dst[x * 4u + 0u] = row[x * 3u + 2u];
                dst[x * 4u + 1u] = row[x * 3u + 1u];
                dst[x * 4u + 2u] = row[x * 3u + 0u];
                dst[x * 4u + 3u] = 255u;
            }
        } else if (bpp == 32u) {
            for (x = 0u; x < w; x++) {
                DWORD px = rd_u32(row + x * 4u);
                dst[x * 4u + 0u] = scale_channel(px, g_info.red_mask, rs, rb);
                dst[x * 4u + 1u] = scale_channel(px, g_info.green_mask, gs, gb);
                dst[x * 4u + 2u] = scale_channel(px, g_info.blue_mask, bs, bb);
                dst[x * 4u + 3u] = g_info.has_alpha_mask
                    ? scale_channel(px, g_info.alpha_mask, as, ab)
                    : 255u;
            }
        } else {
            return set_err(BMP_ERR_BAD_BPP);
        }
    }

    return set_err((LONG)out_needed);
}

/* ---- Public BMP/DIB decode API ---- */

WASM_EXPORT LONG bmp_decode_rgba(const BYTE *data, DWORD len, BYTE *out_rgba, DWORD out_cap) {
    LONG rc = bmp_parse_info(data, len);
    if (rc != BMP_OK) {
        return rc;
    }
    return decode_pixels_internal(data, len, out_rgba, out_cap);
}

WASM_EXPORT LONG bmp_decode_dib_rgba(
    const BYTE *data,
    DWORD len,
    DWORD dib_offset,
    BYTE *out_rgba,
    DWORD out_cap
) {
    LONG rc = bmp_parse_dib(data, len, dib_offset);
    if (rc != BMP_OK) {
        return rc;
    }
    return decode_pixels_internal(data, len, out_rgba, out_cap);
}

/* ---- BMP encoder (RGBA32 -> 24-bpp or 32-bpp BMP) ---- */

WASM_EXPORT LONG bmp_encode_rgba(
    const BYTE *src_rgba,
    DWORD width,
    DWORD height,
    DWORD bpp,
    BYTE top_down,
    BYTE *out_bmp,
    DWORD out_cap
) {
    DWORD stride = 0u;
    DWORD pix_bytes = 0u;
    DWORD total = 0u;
    DWORD off_bits = BMP_FILE_HEADER_SIZE + BMP_INFO_HEADER_SIZE;
    DWORD y;
    DWORD x;

    if (src_rgba == NULL || out_bmp == NULL) {
        return set_err(BMP_ERR_INVALID);
    }
    if (width == 0u || height == 0u || width > BMP_MAX_DIM || height > BMP_MAX_DIM) {
        return set_err(BMP_ERR_BAD_DIM);
    }
    if (bpp != 24u && bpp != 32u) {
        return set_err(BMP_ERR_BAD_BPP);
    }
    if (!calc_row_stride_internal(width, bpp, &stride)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (!mul_u32(stride, height, &pix_bytes)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (!add_u32(off_bits, pix_bytes, &total)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (out_cap < total) {
        return set_err(BMP_ERR_BUFFER_SMALL);
    }

    bmp_zero(out_bmp, off_bits);

    /* BITMAPFILEHEADER (14 bytes) */
    wr_u16(out_bmp + 0, BMP_FILE_SIG);
    wr_u32(out_bmp + 2, total);
    wr_u16(out_bmp + 6, 0u);
    wr_u16(out_bmp + 8, 0u);
    wr_u32(out_bmp + 10, off_bits);

    /* BITMAPINFOHEADER (40 bytes) */
    wr_u32(out_bmp + 14, BMP_INFO_HEADER_SIZE);
    wr_i32(out_bmp + 18, (LONG)width);
    wr_i32(out_bmp + 22, top_down ? -(LONG)height : (LONG)height);
    wr_u16(out_bmp + 26, 1u);
    wr_u16(out_bmp + 28, (WORD)bpp);
    wr_u32(out_bmp + 30, BMP_BI_RGB);
    wr_u32(out_bmp + 34, pix_bytes);
    wr_i32(out_bmp + 38, 0);
    wr_i32(out_bmp + 42, 0);
    wr_u32(out_bmp + 46, 0u);
    wr_u32(out_bmp + 50, 0u);

    for (y = 0u; y < height; y++) {
        DWORD dst_y = top_down ? y : (height - 1u - y);
        const BYTE *src_row = src_rgba + (size_t)y * (size_t)width * 4u;
        BYTE *dst_row = out_bmp + off_bits + (size_t)dst_y * (size_t)stride;

        if (bpp == 24u) {
            for (x = 0u; x < width; x++) {
                dst_row[x * 3u + 0u] = src_row[x * 4u + 2u];
                dst_row[x * 3u + 1u] = src_row[x * 4u + 1u];
                dst_row[x * 3u + 2u] = src_row[x * 4u + 0u];
            }
            if (stride > width * 3u) {
                bmp_zero(dst_row + width * 3u, stride - width * 3u);
            }
        } else {
            for (x = 0u; x < width; x++) {
                dst_row[x * 4u + 0u] = src_row[x * 4u + 2u];
                dst_row[x * 4u + 1u] = src_row[x * 4u + 1u];
                dst_row[x * 4u + 2u] = src_row[x * 4u + 0u];
                dst_row[x * 4u + 3u] = src_row[x * 4u + 3u];
            }
        }
    }

    return set_err((LONG)total);
}

/* ---- ICO / CUR container parser and selector ---- */

WASM_EXPORT LONG bmp_ico_parse(const BYTE *data, DWORD len) {
    WORD reserved;
    WORD type;
    WORD count;
    DWORD dir_bytes;
    DWORD i;

    bmp_zero(&g_ico, sizeof(g_ico));

    if (data == NULL || len < BMP_ICO_HEADER_SIZE) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    reserved = rd_u16(data + 0);
    type = rd_u16(data + 2);
    count = rd_u16(data + 4);

    if (reserved != 0u || (type != BMP_ICO_TYPE_ICON && type != BMP_ICO_TYPE_CURSOR)) {
        return set_err(BMP_ERR_BAD_SIG);
    }
    if (count == 0u || count > BMP_ICO_MAX_ENTRIES) {
        return set_err(BMP_ERR_BAD_HEADER);
    }
    if (!mul_u32((DWORD)count, BMP_ICO_ENTRY_SIZE, &dir_bytes) ||
        !add_u32(BMP_ICO_HEADER_SIZE, dir_bytes, &dir_bytes)) {
        return set_err(BMP_ERR_OVERFLOW);
    }
    if (len < dir_bytes) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    for (i = 0u; i < (DWORD)count; i++) {
        const BYTE *e = data + BMP_ICO_HEADER_SIZE + i * BMP_ICO_ENTRY_SIZE;
        BmpIcoEntry *dst = &g_ico.entries[i];
        DWORD w = (DWORD)e[0];
        DWORD h = (DWORD)e[1];
        DWORD colors = (DWORD)e[2];
        WORD field4 = rd_u16(e + 4);
        WORD field6 = rd_u16(e + 6);
        DWORD bytes_in_res = rd_u32(e + 8);
        DWORD img_off = rd_u32(e + 12);
        DWORD img_end = 0u;

        if (img_off < dir_bytes || !add_u32(img_off, bytes_in_res, &img_end) || img_end > len) {
            return set_err(BMP_ERR_BAD_OFFSET);
        }

        dst->width = (w == 0u) ? 256u : w;
        dst->height = (h == 0u) ? 256u : h;
        dst->color_count = colors;
        if (type == BMP_ICO_TYPE_CURSOR) {
            dst->planes = 1u;
            dst->bit_count = 0u;
            dst->hotspot_x = field4;
            dst->hotspot_y = field6;
        } else {
            dst->planes = field4;
            dst->bit_count = field6;
            dst->hotspot_x = 0u;
            dst->hotspot_y = 0u;
        }
        dst->bytes_in_res = bytes_in_res;
        dst->image_offset = img_off;
        dst->is_png = (BYTE)(is_png_signature(data + img_off, bytes_in_res) ? 1u : 0u);
    }

    g_ico.type = type;
    g_ico.count = count;
    g_ico.src_len = len;
    g_ico.valid = 1u;
    return set_err((LONG)count);
}

WASM_EXPORT DWORD bmp_ico_type(void) {
    return g_ico.valid ? (DWORD)g_ico.type : 0u;
}

WASM_EXPORT DWORD bmp_ico_count(void) {
    return g_ico.valid ? (DWORD)g_ico.count : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_width(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? g_ico.entries[idx].width : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_height(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? g_ico.entries[idx].height : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_color_count(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? g_ico.entries[idx].color_count : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_planes(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? (DWORD)g_ico.entries[idx].planes : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_bpp(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? (DWORD)g_ico.entries[idx].bit_count : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_hotspot_x(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? (DWORD)g_ico.entries[idx].hotspot_x : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_hotspot_y(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? (DWORD)g_ico.entries[idx].hotspot_y : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_bytes(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? g_ico.entries[idx].bytes_in_res : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_offset(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? g_ico.entries[idx].image_offset : 0u;
}

WASM_EXPORT DWORD bmp_ico_entry_is_png(DWORD idx) {
    return (g_ico.valid && idx < g_ico.count) ? (DWORD)g_ico.entries[idx].is_png : 0u;
}

/*
 * Best-frame selector modeled on Windows LookupIconIdFromDirectoryEx:
 *   1. Prefer exact target size match.
 *   2. Prefer images >= target size over smaller ones (avoid upscaling blur).
 *   3. Minimize L1 size distance |w - target_w| + |h - target_h|.
 *   4. For equal size score, prefer bpp >= target_bpp, then closest bpp,
 *      then highest bpp.
 */
WASM_EXPORT LONG bmp_ico_select_best(DWORD target_w, DWORD target_h, DWORD target_bpp) {
    DWORD best_idx = 0u;
    DWORD best_size_tier = 3u;
    DWORD best_size_dist = 0xFFFFFFFFu;
    DWORD best_bpp_tier = 3u;
    DWORD best_bpp_dist = 0xFFFFFFFFu;
    DWORD best_bpp = 0u;
    DWORD i;

    if (!g_ico.valid || g_ico.count == 0u) {
        return set_err(BMP_ERR_NOT_PARSED);
    }

    for (i = 0u; i < (DWORD)g_ico.count; i++) {
        const BmpIcoEntry *e = &g_ico.entries[i];
        DWORD dw = (e->width >= target_w) ? (e->width - target_w) : (target_w - e->width);
        DWORD dh = (e->height >= target_h) ? (e->height - target_h) : (target_h - e->height);
        DWORD size_dist = dw + dh;
        DWORD size_tier;
        DWORD bpp = (DWORD)e->bit_count;
        DWORD bpp_tier;
        DWORD bpp_dist;
        int better = 0;

        if (e->width == target_w && e->height == target_h) {
            size_tier = 0u;
        } else if (e->width >= target_w && e->height >= target_h) {
            size_tier = 1u;
        } else {
            size_tier = 2u;
        }

        if (target_bpp == 0u || bpp == target_bpp) {
            bpp_tier = 0u;
            bpp_dist = 0u;
        } else if (bpp > target_bpp) {
            bpp_tier = 1u;
            bpp_dist = bpp - target_bpp;
        } else {
            bpp_tier = 2u;
            bpp_dist = target_bpp - bpp;
        }

        if (size_tier < best_size_tier) {
            better = 1;
        } else if (size_tier == best_size_tier) {
            if (size_dist < best_size_dist) {
                better = 1;
            } else if (size_dist == best_size_dist) {
                if (bpp_tier < best_bpp_tier) {
                    better = 1;
                } else if (bpp_tier == best_bpp_tier) {
                    if (bpp_dist < best_bpp_dist) {
                        better = 1;
                    } else if (bpp_dist == best_bpp_dist && bpp > best_bpp) {
                        better = 1;
                    }
                }
            }
        }

        if (better) {
            best_idx = i;
            best_size_tier = size_tier;
            best_size_dist = size_dist;
            best_bpp_tier = bpp_tier;
            best_bpp_dist = bpp_dist;
            best_bpp = bpp;
        }
    }

    return set_err((LONG)best_idx);
}

/*
 * Decode a DIB-backed ICO/CUR frame (XOR color bitmap + 1-bpp AND mask).
 * Embedded PNG frames return BMP_ERR_UNSUPPORTED so callers hand them to
 * modern-pngcodec.wasm.
 */
WASM_EXPORT LONG bmp_ico_decode_entry(
    const BYTE *data,
    DWORD len,
    DWORD idx,
    BYTE *out_rgba,
    DWORD out_cap
) {
    const BmpIcoEntry *e;
    LONG rc;
    DWORD xor_bytes = 0u;
    DWORD and_stride = 0u;
    DWORD and_bytes = 0u;
    DWORD and_offset = 0u;
    DWORD y;
    DWORD x;

    if (!g_ico.valid) {
        return set_err(BMP_ERR_NOT_PARSED);
    }
    if (idx >= (DWORD)g_ico.count) {
        return set_err(BMP_ERR_BAD_INDEX);
    }
    e = &g_ico.entries[idx];
    if (e->is_png) {
        return set_err(BMP_ERR_UNSUPPORTED);
    }
    if (data == NULL || e->image_offset > len || (len - e->image_offset) < e->bytes_in_res) {
        return set_err(BMP_ERR_TRUNCATED);
    }

    /* ICO/CUR BITMAPINFOHEADER stores combined XOR+AND height (2 * icon height) */
    rc = parse_dib_header_internal(data, e->image_offset + e->bytes_in_res, e->image_offset, 0u, e->height);
    if (rc != BMP_OK) {
        return rc;
    }

    rc = decode_pixels_internal(data, e->image_offset + e->bytes_in_res, out_rgba, out_cap);
    if (rc < 0) {
        return rc;
    }

    /* Apply 1-bpp bottom-up AND transparency mask when present and no alpha mask overrides it */
    if (!mul_u32(g_info.stride, g_info.height, &xor_bytes) ||
        !add_u32(g_info.pixel_offset, xor_bytes, &and_offset) ||
        !calc_row_stride_internal(g_info.width, 1u, &and_stride) ||
        !mul_u32(and_stride, g_info.height, &and_bytes)) {
        return set_err(BMP_ERR_OVERFLOW);
    }

    if ((e->image_offset + e->bytes_in_res) >= and_offset &&
        ((e->image_offset + e->bytes_in_res) - and_offset) >= and_bytes &&
        g_info.bit_count < 32u) {
        for (y = 0u; y < g_info.height; y++) {
            DWORD src_y = g_info.height - 1u - y;
            const BYTE *mask_row = data + and_offset + (size_t)src_y * (size_t)and_stride;
            BYTE *dst_row = out_rgba + (size_t)y * (size_t)g_info.width * 4u;
            for (x = 0u; x < g_info.width; x++) {
                BYTE m = mask_row[x >> 3];
                DWORD transparent = (DWORD)((m >> (7u - (x & 7u))) & 1u);
                if (transparent != 0u) {
                    dst_row[x * 4u + 3u] = 0u;
                }
            }
        }
    }

    return rc;
}
