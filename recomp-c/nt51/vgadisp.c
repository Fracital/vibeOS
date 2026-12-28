/*
 * vgadisp.c - Windows XP SP1 VGA Display Driver (vga.dll) core helpers
 *             ported to freestanding C->WASM.
 *
 * Source references (NT 5.1 XPSP1):
 *   drivers/video/ms/vga/disp/4bpp/bitblt.h  - AVEC_* polynomial term masks
 *   drivers/video/ms/vga/disp/4bpp/bitblt.c  - gajRop[256], jRop3ToMix[256]
 *   drivers/video/ms/vga/disp/4bpp/paint.c   - gaMix[17] (ROP2 -> ROP3)
 *   drivers/video/ms/vga/disp/8bpp/paint.c   - gaMix[17] (identical table)
 *   drivers/video/ms/vga/disp/4bpp/gdiinfo.c - logPalVGA (16-color palette)
 *   drivers/video/ms/vga/disp/4bpp/color.c   - ulNibbleToDword[16]
 *   drivers/video/ms/vga/disp/4bpp/lines.h   - DDA / Bresenham constants
 */

typedef unsigned char      uint8_t;
typedef signed int         int32_t;
typedef unsigned int       uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* From drivers/video/ms/vga/disp/4bpp/bitblt.h */
#define AVEC_NOT          0x01u
#define AVEC_D            0x02u
#define AVEC_S            0x04u
#define AVEC_P            0x08u
#define AVEC_DS           0x10u
#define AVEC_DP           0x20u
#define AVEC_SP           0x40u
#define AVEC_DSP          0x80u

#define AVEC_NEED_SOURCE  (AVEC_S | AVEC_DS | AVEC_SP | AVEC_DSP)
#define AVEC_NEED_PATTERN (AVEC_P | AVEC_DP | AVEC_SP | AVEC_DSP)

/* GDI binary raster ops (ROP2, 1..16) */
#define R2_BLACK          1u
#define R2_NOTMERGEPEN    2u
#define R2_MASKNOTPEN     3u
#define R2_NOTCOPYPEN     4u
#define R2_MASKPENNOT     5u
#define R2_NOT            6u
#define R2_XORPEN         7u
#define R2_NOTMASKPEN     8u
#define R2_MASKPEN        9u
#define R2_NOTXORPEN      10u
#define R2_NOP            11u
#define R2_MERGENOTPEN    12u
#define R2_COPYPEN        13u
#define R2_MERGEPENNOT    14u
#define R2_MERGEPEN       15u
#define R2_WHITE          16u

/* From drivers/video/ms/vga/disp/4bpp/paint.c: gaMix[] */
static const uint8_t s_ga_mix[17] = {
    0xFFu, /* 0 -> R2_WHITE (allows gaMix[mix & 0x0F]) */
    0x00u, /* R2_BLACK       */
    0x05u, /* R2_NOTMERGEPEN */
    0x0Au, /* R2_MASKNOTPEN  */
    0x0Fu, /* R2_NOTCOPYPEN  */
    0x50u, /* R2_MASKPENNOT  */
    0x55u, /* R2_NOT         */
    0x5Au, /* R2_XORPEN      */
    0x5Fu, /* R2_NOTMASKPEN  */
    0xA0u, /* R2_MASKPEN     */
    0xA5u, /* R2_NOTXORPEN   */
    0xAAu, /* R2_NOP         */
    0xAFu, /* R2_MERGENOTPEN */
    0xF0u, /* R2_COPYPEN     */
    0xF5u, /* R2_MERGEPENNOT */
    0xFAu, /* R2_MERGEPEN    */
    0xFFu  /* R2_WHITE       */
};

/* From drivers/video/ms/vga/disp/4bpp/bitblt.c: gajRop[256] */
static const uint8_t s_gaj_rop[256] = {
    0x00, 0xff, 0xb2, 0x4d, 0xd4, 0x2b, 0x66, 0x99,
    0x90, 0x6f, 0x22, 0xdd, 0x44, 0xbb, 0xf6, 0x09,
    0xe8, 0x17, 0x5a, 0xa5, 0x3c, 0xc3, 0x8e, 0x71,
    0x78, 0x87, 0xca, 0x35, 0xac, 0x53, 0x1e, 0xe1,
    0xa0, 0x5f, 0x12, 0xed, 0x74, 0x8b, 0xc6, 0x39,
    0x30, 0xcf, 0x82, 0x7d, 0xe4, 0x1b, 0x56, 0xa9,
    0x48, 0xb7, 0xfa, 0x05, 0x9c, 0x63, 0x2e, 0xd1,
    0xd8, 0x27, 0x6a, 0x95, 0x0c, 0xf3, 0xbe, 0x41,
    0xc0, 0x3f, 0x72, 0x8d, 0x14, 0xeb, 0xa6, 0x59,
    0x50, 0xaf, 0xe2, 0x1d, 0x84, 0x7b, 0x36, 0xc9,
    0x28, 0xd7, 0x9a, 0x65, 0xfc, 0x03, 0x4e, 0xb1,
    0xb8, 0x47, 0x0a, 0xf5, 0x6c, 0x93, 0xde, 0x21,
    0x60, 0x9f, 0xd2, 0x2d, 0xb4, 0x4b, 0x06, 0xf9,
    0xf0, 0x0f, 0x42, 0xbd, 0x24, 0xdb, 0x96, 0x69,
    0x88, 0x77, 0x3a, 0xc5, 0x5c, 0xa3, 0xee, 0x11,
    0x18, 0xe7, 0xaa, 0x55, 0xcc, 0x33, 0x7e, 0x81,
    0x80, 0x7f, 0x32, 0xcd, 0x54, 0xab, 0xe6, 0x19,
    0x10, 0xef, 0xa2, 0x5d, 0xc4, 0x3b, 0x76, 0x89,
    0x68, 0x97, 0xda, 0x25, 0xbc, 0x43, 0x0e, 0xf1,
    0xf8, 0x07, 0x4a, 0xb5, 0x2c, 0xd3, 0x9e, 0x61,
    0x20, 0xdf, 0x92, 0x6d, 0xf4, 0x0b, 0x46, 0xb9,
    0xb0, 0x4f, 0x02, 0xfd, 0x64, 0x9b, 0xd6, 0x29,
    0xc8, 0x37, 0x7a, 0x85, 0x1c, 0xe3, 0xae, 0x51,
    0x58, 0xa7, 0xea, 0x15, 0x8c, 0x73, 0x3e, 0xc1,
    0x40, 0xbf, 0xf2, 0x0d, 0x94, 0x6b, 0x26, 0xd9,
    0xd0, 0x2f, 0x62, 0x9d, 0x04, 0xfb, 0xb6, 0x49,
    0xa8, 0x57, 0x1a, 0xe5, 0x7c, 0x83, 0xce, 0x31,
    0x38, 0xc7, 0x8a, 0x75, 0xec, 0x13, 0x5e, 0xa1,
    0xe0, 0x1f, 0x52, 0xad, 0x34, 0xcb, 0x86, 0x79,
    0x70, 0x8f, 0xc2, 0x3d, 0xa4, 0x5b, 0x16, 0xe9,
    0x08, 0xf7, 0xba, 0x45, 0xdc, 0x23, 0x6e, 0x91,
    0x98, 0x67, 0x2a, 0xd5, 0x4c, 0xb3, 0xfe, 0x01
};

/* From drivers/video/ms/vga/disp/4bpp/bitblt.c: jRop3ToMix[256] */
static const uint8_t s_rop3_to_mix[256] = {
    R2_BLACK, 0, 0, 0, 0, R2_NOTMERGEPEN, 0, 0,
    0, 0, R2_MASKNOTPEN, 0, 0, 0, 0, R2_NOTCOPYPEN,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    R2_MASKPENNOT, 0, 0, 0, 0, R2_NOT, 0, 0,
    0, 0, R2_XORPEN, 0, 0, 0, 0, R2_NOTMASKPEN,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    R2_MASKPEN, 0, 0, 0, 0, R2_NOTXORPEN, 0, 0,
    0, 0, R2_NOP, 0, 0, 0, 0, R2_MERGENOTPEN,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0,
    R2_COPYPEN, 0, 0, 0, 0, R2_MERGEPENNOT, 0, 0,
    0, 0, R2_MERGEPEN, 0, 0, 0, 0, R2_WHITE
};

/*
 * From drivers/video/ms/vga/disp/4bpp/gdiinfo.c: logPalVGA
 * Stored as { peRed, peGreen, peBlue }.
 */
static const uint8_t s_vga_pal[16][3] = {
    { 0x00u, 0x00u, 0x00u }, /*  0: Black        */
    { 0x80u, 0x00u, 0x00u }, /*  1: Dark Red     */
    { 0x00u, 0x80u, 0x00u }, /*  2: Dark Green   */
    { 0x80u, 0x80u, 0x00u }, /*  3: Dark Yellow  */
    { 0x00u, 0x00u, 0x80u }, /*  4: Dark Blue    */
    { 0x80u, 0x00u, 0x80u }, /*  5: Dark Magenta */
    { 0x00u, 0x80u, 0x80u }, /*  6: Dark Cyan    */
    { 0x80u, 0x80u, 0x80u }, /*  7: Dark Gray    */
    { 0xC0u, 0xC0u, 0xC0u }, /*  8: Light Gray   */
    { 0xFFu, 0x00u, 0x00u }, /*  9: Red          */
    { 0x00u, 0xFFu, 0x00u }, /* 10: Green        */
    { 0xFFu, 0xFFu, 0x00u }, /* 11: Yellow       */
    { 0x00u, 0x00u, 0xFFu }, /* 12: Blue         */
    { 0xFFu, 0x00u, 0xFFu }, /* 13: Magenta      */
    { 0x00u, 0xFFu, 0xFFu }, /* 14: Cyan         */
    { 0xFFu, 0xFFu, 0xFFu }  /* 15: White        */
};

/* From drivers/video/ms/vga/disp/4bpp/color.c: ulNibbleToDword[16] */
static const uint32_t s_nibble_to_dword[16] = {
    0x00000000u, 0x01010101u, 0x02020202u, 0x03030303u,
    0x04040404u, 0x05050505u, 0x06060606u, 0x07070707u,
    0x08080808u, 0x09090909u, 0x0A0A0A0Au, 0x0B0B0B0Bu,
    0x0C0C0C0Cu, 0x0D0D0D0Du, 0x0E0E0E0Eu, 0x0F0F0F0Fu
};

/* Static buffers to stay well under the 64 KiB wasm32 stack limit. */
#define MAX_PLANE_BYTES 256u
#define MAX_LINE_POINTS 512u

static uint8_t s_plane_buf[4][MAX_PLANE_BYTES];
static uint8_t s_chunky_buf[MAX_PLANE_BYTES * 4u];
static int32_t s_rect_out[4];
static int32_t s_line_x[MAX_LINE_POINTS];
static int32_t s_line_y[MAX_LINE_POINTS];

/*
 * Bitwise 32-bit GDI ROP3 evaluator over (dst, src, pat) for all 256 codes.
 * Truth table index is (pat_bit << 2) | (src_bit << 1) | dst_bit.
 */
WASM_EXPORT uint32_t vgadisp_rop3_eval(uint32_t rop3, uint32_t dst, uint32_t src, uint32_t pat)
{
    uint32_t r = rop3 & 0xFFu;
    uint32_t out = 0u;
    uint32_t np = ~pat;
    uint32_t ns = ~src;
    uint32_t nd = ~dst;

    /* Fast paths for common GDI ternary ROPs */
    switch (r) {
    case 0x00u: return 0u;                       /* BLACKNESS   */
    case 0x11u: return ~(dst | src);             /* NOTSRCERASE */
    case 0x33u: return ns;                       /* NOTSRCCOPY  */
    case 0x44u: return src & nd;                 /* SRCERASE    */
    case 0x55u: return nd;                       /* DSTINVERT   */
    case 0x5Au: return pat ^ dst;                /* PATINVERT   */
    case 0x66u: return src ^ dst;                /* SRCINVERT   */
    case 0x88u: return src & dst;                /* SRCAND      */
    case 0xBBu: return ns | dst;                 /* MERGEPAINT  */
    case 0xCCu: return src;                      /* SRCCOPY     */
    case 0xEEu: return src | dst;                /* SRCPAINT    */
    case 0xF0u: return pat;                      /* PATCOPY     */
    case 0xFFu: return 0xFFFFFFFFu;              /* WHITENESS   */
    default: break;
    }

    if (r & 0x01u) out |= (np & ns & nd);
    if (r & 0x02u) out |= (np & ns & dst);
    if (r & 0x04u) out |= (np & src & nd);
    if (r & 0x08u) out |= (np & src & dst);
    if (r & 0x10u) out |= (pat & ns & nd);
    if (r & 0x20u) out |= (pat & ns & dst);
    if (r & 0x40u) out |= (pat & src & nd);
    if (r & 0x80u) out |= (pat & src & dst);
    return out;
}

WASM_EXPORT uint32_t vgadisp_rop3_to_avec(uint32_t rop3)
{
    return (uint32_t)s_gaj_rop[rop3 & 0xFFu];
}

WASM_EXPORT uint32_t vgadisp_rop3_needs_source(uint32_t rop3)
{
    return (s_gaj_rop[rop3 & 0xFFu] & AVEC_NEED_SOURCE) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t vgadisp_rop3_needs_pattern(uint32_t rop3)
{
    return (s_gaj_rop[rop3 & 0xFFu] & AVEC_NEED_PATTERN) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t vgadisp_rop3_to_rop2(uint32_t rop3)
{
    return (uint32_t)s_rop3_to_mix[rop3 & 0xFFu];
}

/* Converts GDI ROP2 mix (1..16) to ROP3 (0x00..0xFF) via gaMix[]. */
WASM_EXPORT uint32_t vgadisp_rop2_to_rop3(uint32_t rop2)
{
    return (uint32_t)s_ga_mix[rop2 & 0x0Fu];
}

WASM_EXPORT uint32_t vgadisp_rop2_eval(uint32_t rop2, uint32_t dst, uint32_t pen)
{
    return vgadisp_rop3_eval((uint32_t)s_ga_mix[rop2 & 0x0Fu], dst, 0u, pen);
}

/*
 * Splits/combines 8 pixels across 4 bitplanes (plane 0..3 -> bits 0..3).
 * Plane byte bit 7 is pixel 0; bit 0 is pixel 7.
 * Packed 32-bit word stores pixel 0 in bits 31..28 down to pixel 7 in bits 3..0.
 */
WASM_EXPORT uint32_t vgadisp_planar_to_chunky_8(uint32_t p0, uint32_t p1, uint32_t p2, uint32_t p3)
{
    uint32_t out = 0u;
    uint32_t i;

    for (i = 0u; i < 8u; i++) {
        uint32_t shift = 7u - i;
        uint32_t px = ((p0 >> shift) & 1u)
                    | (((p1 >> shift) & 1u) << 1)
                    | (((p2 >> shift) & 1u) << 2)
                    | (((p3 >> shift) & 1u) << 3);
        out = (out << 4) | px;
    }
    return out;
}

WASM_EXPORT uint32_t vgadisp_chunky_to_planar_plane(uint32_t packed, uint32_t plane)
{
    uint32_t bit = plane & 3u;
    uint32_t out = 0u;
    uint32_t i;

    for (i = 0u; i < 8u; i++) {
        uint32_t px = (packed >> ((7u - i) * 4u)) & 0x0Fu;
        out = (out << 1) | ((px >> bit) & 1u);
    }
    return out;
}

WASM_EXPORT uint8_t *vgadisp_get_plane_buf(uint32_t plane)
{
    return s_plane_buf[plane & 3u];
}

WASM_EXPORT uint8_t *vgadisp_get_chunky_buf(void)
{
    return s_chunky_buf;
}

WASM_EXPORT uint32_t vgadisp_planar_to_chunky_buf(uint32_t num_bytes)
{
    uint32_t n = num_bytes > MAX_PLANE_BYTES ? MAX_PLANE_BYTES : num_bytes;
    uint32_t i;

    for (i = 0u; i < n; i++) {
        uint32_t packed = vgadisp_planar_to_chunky_8(
            (uint32_t)s_plane_buf[0][i],
            (uint32_t)s_plane_buf[1][i],
            (uint32_t)s_plane_buf[2][i],
            (uint32_t)s_plane_buf[3][i]);
        uint32_t o = i * 4u;
        s_chunky_buf[o + 0u] = (uint8_t)((packed >> 24) & 0xFFu);
        s_chunky_buf[o + 1u] = (uint8_t)((packed >> 16) & 0xFFu);
        s_chunky_buf[o + 2u] = (uint8_t)((packed >> 8) & 0xFFu);
        s_chunky_buf[o + 3u] = (uint8_t)(packed & 0xFFu);
    }
    return n * 4u;
}

WASM_EXPORT uint32_t vgadisp_chunky_to_planar_buf(uint32_t num_groups)
{
    uint32_t n = num_groups > MAX_PLANE_BYTES ? MAX_PLANE_BYTES : num_groups;
    uint32_t i;

    for (i = 0u; i < n; i++) {
        uint32_t o = i * 4u;
        uint32_t packed = ((uint32_t)s_chunky_buf[o + 0u] << 24)
                        | ((uint32_t)s_chunky_buf[o + 1u] << 16)
                        | ((uint32_t)s_chunky_buf[o + 2u] << 8)
                        | (uint32_t)s_chunky_buf[o + 3u];
        s_plane_buf[0][i] = (uint8_t)vgadisp_chunky_to_planar_plane(packed, 0u);
        s_plane_buf[1][i] = (uint8_t)vgadisp_chunky_to_planar_plane(packed, 1u);
        s_plane_buf[2][i] = (uint8_t)vgadisp_chunky_to_planar_plane(packed, 2u);
        s_plane_buf[3][i] = (uint8_t)vgadisp_chunky_to_planar_plane(packed, 3u);
    }
    return n;
}

/* Returns 0x00RRGGBB for VGA palette index 0..15. */
WASM_EXPORT uint32_t vgadisp_palette_rgb(uint32_t index)
{
    uint32_t idx = index & 0x0Fu;
    return ((uint32_t)s_vga_pal[idx][0] << 16)
         | ((uint32_t)s_vga_pal[idx][1] << 8)
         | (uint32_t)s_vga_pal[idx][2];
}

/* Returns Win32 COLORREF (0x00BBGGRR) for VGA palette index 0..15. */
WASM_EXPORT uint32_t vgadisp_palette_entry(uint32_t index)
{
    uint32_t idx = index & 0x0Fu;
    return ((uint32_t)s_vga_pal[idx][2] << 16)
         | ((uint32_t)s_vga_pal[idx][1] << 8)
         | (uint32_t)s_vga_pal[idx][0];
}

WASM_EXPORT uint32_t vgadisp_nibble_to_dword(uint32_t nibble)
{
    return s_nibble_to_dword[nibble & 0x0Fu];
}

/* Nearest-color match in 16-color VGA palette by squared RGB Euclidean distance. */
WASM_EXPORT uint32_t vgadisp_palette_match_rgb(uint32_t r, uint32_t g, uint32_t b)
{
    int32_t ri = (int32_t)(r & 0xFFu);
    int32_t gi = (int32_t)(g & 0xFFu);
    int32_t bi = (int32_t)(b & 0xFFu);
    uint32_t best_idx = 0u;
    uint32_t best_dist = 0xFFFFFFFFu;
    uint32_t i;

    for (i = 0u; i < 16u; i++) {
        int32_t dr = ri - (int32_t)s_vga_pal[i][0];
        int32_t dg = gi - (int32_t)s_vga_pal[i][1];
        int32_t db = bi - (int32_t)s_vga_pal[i][2];
        uint32_t dist = (uint32_t)(dr * dr + dg * dg + db * db);
        if (dist < best_dist) {
            best_dist = dist;
            best_idx = i;
            if (dist == 0u) {
                break;
            }
        }
    }
    return best_idx;
}

WASM_EXPORT uint32_t vgadisp_palette_match_colorref(uint32_t rgb24)
{
    return vgadisp_palette_match_rgb((rgb24 >> 16) & 0xFFu,
                                     (rgb24 >> 8) & 0xFFu,
                                     rgb24 & 0xFFu);
}

/* RECTL helpers (NT GDI convention: left/top inclusive, right/bottom exclusive). */
WASM_EXPORT uint32_t vgadisp_rect_is_empty(int32_t left, int32_t top, int32_t right, int32_t bottom)
{
    return (right <= left || bottom <= top) ? 1u : 0u;
}

WASM_EXPORT int32_t vgadisp_rect_get_out(uint32_t idx)
{
    return s_rect_out[idx & 3u];
}

WASM_EXPORT uint32_t vgadisp_rect_intersect(int32_t l1, int32_t t1, int32_t r1, int32_t b1,
                                int32_t l2, int32_t t2, int32_t r2, int32_t b2)
{
    int32_t l = l1 > l2 ? l1 : l2;
    int32_t t = t1 > t2 ? t1 : t2;
    int32_t r = r1 < r2 ? r1 : r2;
    int32_t b = b1 < b2 ? b1 : b2;

    if (r <= l || b <= t) {
        s_rect_out[0] = 0;
        s_rect_out[1] = 0;
        s_rect_out[2] = 0;
        s_rect_out[3] = 0;
        return 0u;
    }
    s_rect_out[0] = l;
    s_rect_out[1] = t;
    s_rect_out[2] = r;
    s_rect_out[3] = b;
    return 1u;
}

WASM_EXPORT uint32_t vgadisp_rect_union(int32_t l1, int32_t t1, int32_t r1, int32_t b1,
                            int32_t l2, int32_t t2, int32_t r2, int32_t b2)
{
    uint32_t e1 = vgadisp_rect_is_empty(l1, t1, r1, b1);
    uint32_t e2 = vgadisp_rect_is_empty(l2, t2, r2, b2);

    if (e1 && e2) {
        s_rect_out[0] = 0;
        s_rect_out[1] = 0;
        s_rect_out[2] = 0;
        s_rect_out[3] = 0;
        return 0u;
    }
    if (e1) {
        s_rect_out[0] = l2;
        s_rect_out[1] = t2;
        s_rect_out[2] = r2;
        s_rect_out[3] = b2;
        return 1u;
    }
    if (e2) {
        s_rect_out[0] = l1;
        s_rect_out[1] = t1;
        s_rect_out[2] = r1;
        s_rect_out[3] = b1;
        return 1u;
    }
    s_rect_out[0] = l1 < l2 ? l1 : l2;
    s_rect_out[1] = t1 < t2 ? t1 : t2;
    s_rect_out[2] = r1 > r2 ? r1 : r2;
    s_rect_out[3] = b1 > b2 ? b1 : b2;
    return 1u;
}

WASM_EXPORT uint32_t vgadisp_rect_contains_pt(int32_t left, int32_t top, int32_t right, int32_t bottom,
                                  int32_t x, int32_t y)
{
    return (x >= left && x < right && y >= top && y < bottom) ? 1u : 0u;
}

/* Bresenham integer line helpers. */
WASM_EXPORT uint32_t vgadisp_bresenham_count(int32_t x0, int32_t y0, int32_t x1, int32_t y1)
{
    int32_t dx = x1 - x0;
    int32_t dy = y1 - y0;
    uint32_t adx = (uint32_t)(dx < 0 ? -dx : dx);
    uint32_t ady = (uint32_t)(dy < 0 ? -dy : dy);
    return (adx > ady ? adx : ady) + 1u;
}

WASM_EXPORT uint32_t vgadisp_bresenham_generate(int32_t x0, int32_t y0, int32_t x1, int32_t y1,
                                    uint32_t max_pts)
{
    int32_t dx = x1 - x0;
    int32_t dy = y1 - y0;
    int32_t adx = dx < 0 ? -dx : dx;
    int32_t ady = dy < 0 ? -dy : dy;
    int32_t sx = dx < 0 ? -1 : 1;
    int32_t sy = dy < 0 ? -1 : 1;
    int32_t err = adx - ady;
    int32_t x = x0;
    int32_t y = y0;
    uint32_t limit = max_pts > MAX_LINE_POINTS ? MAX_LINE_POINTS : max_pts;
    uint32_t count = 0u;

    while (count < limit) {
        int32_t e2;
        s_line_x[count] = x;
        s_line_y[count] = y;
        count++;
        if (x == x1 && y == y1) {
            break;
        }
        e2 = err * 2;
        if (e2 > -ady) {
            err -= ady;
            x += sx;
        }
        if (e2 < adx) {
            err += adx;
            y += sy;
        }
    }
    return count;
}

WASM_EXPORT int32_t vgadisp_bresenham_get_x(uint32_t idx)
{
    return idx < MAX_LINE_POINTS ? s_line_x[idx] : 0;
}

WASM_EXPORT int32_t vgadisp_bresenham_get_y(uint32_t idx)
{
    return idx < MAX_LINE_POINTS ? s_line_y[idx] : 0;
}
