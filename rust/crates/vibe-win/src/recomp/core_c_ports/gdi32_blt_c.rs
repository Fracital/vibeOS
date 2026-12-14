//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/gdi32_blt_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) `gdi32.dll` blitting and ClearType
//! subpixel rendering core:
//! - Authentic NT 5.1 Win32 `WM_*` paint/display messages, `ID_*` internal
//!   GDI object/operation identifiers, ROP2/ROP3 codes, `StretchBlt` modes,
//!   `BLENDFUNCTION` flags, and ClearType font-smoothing constants
//! - `BitBlt`: exact 256-ROP3 boolean truth-table evaluator (with fast paths
//!   for `SRCCOPY`, `SRCINVERT`, `PATCOPY`, `MERGECOPY`, `DSTINVERT`,
//!   `BLACKNESS`, `WHITENESS`, `SRCAND`, `SRCPAINT`, `PATINVERT`), 8x8 pattern
//!   brush tiling with `SetBrushOrgEx`, clip-rect intersection, and 4-quadrant
//!   overlap-safe self-blt traversal
//! - `PatBlt`: exact pattern-only ROP3 fills
//! - `StretchBlt`: `BLACKONWHITE`, `WHITEONBLACK`, `COLORONCOLOR`, and
//!   `HALFTONE` (bilinear magnification and box-filter minification), negative
//!   width/height mirroring, and ROP3 composition
//! - `GdiAlphaBlend` (`AlphaBlend`): `AC_SRC_OVER` with constant alpha and
//!   `AC_SRC_ALPHA` premultiplied per-pixel alpha, exact Win32 validation,
//!   and integrated scaling
//! - `GdiTransparentBlt` (`TransparentBlt`): `COLORREF` color-keyed blt
//! - ClearType 5-tap FIR subpixel filter (`[1, 2, 3, 2, 1] / 9`) over 3x
//!   horizontal oversampled glyph masks, RGB/BGR subpixel stripe orientations,
//!   and deterministic Q16.16 integer gamma/contrast-corrected blending

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* Win32 paint, palette, and display messages (WM_*)                         */
/* ------------------------------------------------------------------------- */

pub const WM_PAINT: u32 = 0x000F;
pub const WM_SETREDRAW: u32 = 0x000B;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const WM_SYSCOLORCHANGE: u32 = 0x0015;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_FONTCHANGE: u32 = 0x001D;
pub const WM_DISPLAYCHANGE: u32 = 0x007E;
pub const WM_NCPAINT: u32 = 0x0085;
pub const WM_QUERYNEWPALETTE: u32 = 0x030F;
pub const WM_PALETTEISCHANGING: u32 = 0x0310;
pub const WM_PALETTECHANGED: u32 = 0x0311;
pub const WM_PRINT: u32 = 0x0317;
pub const WM_PRINTCLIENT: u32 = 0x0318;

/* ------------------------------------------------------------------------- */
/* Internal GDI object and blt operation IDs (ID_*)                          */
/* ------------------------------------------------------------------------- */

pub const ID_GDI_OBJ_PEN: u32 = 1;
pub const ID_GDI_OBJ_BRUSH: u32 = 2;
pub const ID_GDI_OBJ_DC: u32 = 3;
pub const ID_GDI_OBJ_METADC: u32 = 4;
pub const ID_GDI_OBJ_PAL: u32 = 5;
pub const ID_GDI_OBJ_FONT: u32 = 6;
pub const ID_GDI_OBJ_BITMAP: u32 = 7;
pub const ID_GDI_OBJ_REGION: u32 = 8;
pub const ID_GDI_OBJ_MEMDC: u32 = 10;

pub const ID_BLT_OP_BITBLT: u32 = 0x0100;
pub const ID_BLT_OP_PATBLT: u32 = 0x0101;
pub const ID_BLT_OP_STRETCHBLT: u32 = 0x0102;
pub const ID_BLT_OP_ALPHABLEND: u32 = 0x0103;
pub const ID_BLT_OP_TRANSPARENTBLT: u32 = 0x0104;
pub const ID_BLT_OP_CLEARTYPE: u32 = 0x0105;

/* ------------------------------------------------------------------------- */
/* Win32 Ternary Raster Operation (ROP3) codes (wingdi.h)                    */
/* ------------------------------------------------------------------------- */

pub const SRCCOPY: u32 = 0x00CC_0020;
pub const SRCPAINT: u32 = 0x00EE_0086;
pub const SRCAND: u32 = 0x0088_00C6;
pub const SRCINVERT: u32 = 0x0066_0046;
pub const SRCERASE: u32 = 0x0044_0328;
pub const NOTSRCCOPY: u32 = 0x0033_0008;
pub const NOTSRCERASE: u32 = 0x0011_00A6;
pub const MERGECOPY: u32 = 0x00C0_00CA;
pub const MERGEPAINT: u32 = 0x00BB_0226;
pub const PATCOPY: u32 = 0x00F0_0021;
pub const PATPAINT: u32 = 0x00FB_0A09;
pub const PATINVERT: u32 = 0x005A_0049;
pub const DSTINVERT: u32 = 0x0055_0009;
pub const BLACKNESS: u32 = 0x0000_0042;
pub const WHITENESS: u32 = 0x00FF_0062;

pub const NOMIRRORBITMAP: u32 = 0x8000_0000;
pub const CAPTUREBLT: u32 = 0x4000_0000;

/* 8-bit ROP3 truth-table indices (bits 16..23 of Win32 DWORD ROP3) */
pub const ROP3_IDX_BLACKNESS: u8 = 0x00;
pub const ROP3_IDX_NOTSRCERASE: u8 = 0x11;
pub const ROP3_IDX_NOTSRCCOPY: u8 = 0x33;
pub const ROP3_IDX_SRCERASE: u8 = 0x44;
pub const ROP3_IDX_DSTINVERT: u8 = 0x55;
pub const ROP3_IDX_PATINVERT: u8 = 0x5A;
pub const ROP3_IDX_SRCINVERT: u8 = 0x66;
pub const ROP3_IDX_SRCAND: u8 = 0x88;
pub const ROP3_IDX_MERGEPAINT: u8 = 0xBB;
pub const ROP3_IDX_MERGECOPY: u8 = 0xC0;
pub const ROP3_IDX_SRCCOPY: u8 = 0xCC;
pub const ROP3_IDX_SRCPAINT: u8 = 0xEE;
pub const ROP3_IDX_PATCOPY: u8 = 0xF0;
pub const ROP3_IDX_PATPAINT: u8 = 0xFB;
pub const ROP3_IDX_WHITENESS: u8 = 0xFF;

/* ------------------------------------------------------------------------- */
/* Win32 Binary Raster Operation (ROP2) codes                                */
/* ------------------------------------------------------------------------- */

pub const R2_BLACK: u32 = 1;
pub const R2_NOTMERGEPEN: u32 = 2;
pub const R2_MASKNOTPEN: u32 = 3;
pub const R2_NOTCOPYPEN: u32 = 4;
pub const R2_MASKPENNOT: u32 = 5;
pub const R2_NOT: u32 = 6;
pub const R2_XORPEN: u32 = 7;
pub const R2_NOTMASKPEN: u32 = 8;
pub const R2_MASKPEN: u32 = 9;
pub const R2_NOTXORPEN: u32 = 10;
pub const R2_NOP: u32 = 11;
pub const R2_MERGENOTPEN: u32 = 12;
pub const R2_COPYPEN: u32 = 13;
pub const R2_MERGEPENNOT: u32 = 14;
pub const R2_MERGEPEN: u32 = 15;
pub const R2_WHITE: u32 = 16;

/* ------------------------------------------------------------------------- */
/* StretchBlt modes, background modes, and brush styles                      */
/* ------------------------------------------------------------------------- */

pub const BLACKONWHITE: u32 = 1;
pub const WHITEONBLACK: u32 = 2;
pub const COLORONCOLOR: u32 = 3;
pub const HALFTONE: u32 = 4;
pub const MAXSTRETCHBLTMODE: u32 = 4;

pub const STRETCH_ANDSCANS: u32 = BLACKONWHITE;
pub const STRETCH_ORSCANS: u32 = WHITEONBLACK;
pub const STRETCH_DELETESCANS: u32 = COLORONCOLOR;
pub const STRETCH_HALFTONE: u32 = HALFTONE;

pub const TRANSPARENT: u32 = 1;
pub const OPAQUE: u32 = 2;

pub const BS_SOLID: u32 = 0;
pub const BS_NULL: u32 = 1;
pub const BS_HOLLOW: u32 = BS_NULL;
pub const BS_HATCHED: u32 = 2;
pub const BS_PATTERN: u32 = 3;

pub const HS_HORIZONTAL: u32 = 0;
pub const HS_VERTICAL: u32 = 1;
pub const HS_FDIAGONAL: u32 = 2;
pub const HS_BDIAGONAL: u32 = 3;
pub const HS_CROSS: u32 = 4;
pub const HS_DIAGCROSS: u32 = 5;

/* ------------------------------------------------------------------------- */
/* AlphaBlend (BLENDFUNCTION) constants                                      */
/* ------------------------------------------------------------------------- */

pub const AC_SRC_OVER: u8 = 0x00;
pub const AC_SRC_ALPHA: u8 = 0x01;

/* ------------------------------------------------------------------------- */
/* ClearType and font-smoothing constants (NT 5.1)                           */
/* ------------------------------------------------------------------------- */

pub const DEFAULT_QUALITY: u32 = 0;
pub const DRAFT_QUALITY: u32 = 1;
pub const PROOF_QUALITY: u32 = 2;
pub const NONANTIALIASED_QUALITY: u32 = 3;
pub const ANTIALIASED_QUALITY: u32 = 4;
pub const CLEARTYPE_QUALITY: u32 = 5;
pub const CLEARTYPE_NATURAL_QUALITY: u32 = 6;

pub const FE_FONTSMOOTHINGSTANDARD: u32 = 0x0001;
pub const FE_FONTSMOOTHINGCLEARTYPE: u32 = 0x0002;

pub const FE_FONTSMOOTHINGORIENTATIONBGR: u32 = 0x0000;
pub const FE_FONTSMOOTHINGORIENTATIONRGB: u32 = 0x0001;

pub const SPI_GETFONTSMOOTHING: u32 = 0x004A;
pub const SPI_SETFONTSMOOTHING: u32 = 0x004B;
pub const SPI_GETFONTSMOOTHINGTYPE: u32 = 0x200A;
pub const SPI_SETFONTSMOOTHINGTYPE: u32 = 0x200B;
pub const SPI_GETFONTSMOOTHINGCONTRAST: u32 = 0x200C;
pub const SPI_SETFONTSMOOTHINGCONTRAST: u32 = 0x200D;
pub const SPI_GETFONTSMOOTHINGORIENTATION: u32 = 0x2012;
pub const SPI_SETFONTSMOOTHINGORIENTATION: u32 = 0x2013;

pub const CLEARTYPE_CONTRAST_MIN: u32 = 1000;
pub const CLEARTYPE_CONTRAST_DEFAULT: u32 = 1400;
pub const CLEARTYPE_CONTRAST_MAX: u32 = 2200;

pub const CLEARTYPE_FIR_TAPS: usize = 5;
pub const CLEARTYPE_FIR_DEFAULT_SUM: u32 = 9;

pub const GDI_BRUSH_PATTERN_DIM: usize = 8;
pub const GDI_BRUSH_PATTERN_LEN: usize = 64;

/* ------------------------------------------------------------------------- */
/* Core GDI structs                                                          */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GdiPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GdiRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GdiBlendFunction {
    pub blend_op: u8,
    pub blend_flags: u8,
    pub source_constant_alpha: u8,
    pub alpha_format: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GdiBrush {
    pub style: u32,
    pub hatch_style: u32,
    pub color_bgra: u32,
    pub bg_color_bgra: u32,
    pub bk_mode: u32,
    pub pattern_8x8: [u32; GDI_BRUSH_PATTERN_LEN],
    pub org_x: i32,
    pub org_y: i32,
}

impl Default for GdiBrush {
    fn default() -> Self {
        Self::solid(0xFFFF_FFFF)
    }
}

impl GdiBrush {
    pub fn solid(color_bgra: u32) -> Self {
        Self {
            style: BS_SOLID,
            hatch_style: 0,
            color_bgra,
            bg_color_bgra: 0xFFFF_FFFF,
            bk_mode: OPAQUE,
            pattern_8x8: [0u32; GDI_BRUSH_PATTERN_LEN],
            org_x: 0,
            org_y: 0,
        }
    }

    pub fn pattern(pattern_8x8: [u32; GDI_BRUSH_PATTERN_LEN], org_x: i32, org_y: i32) -> Self {
        Self {
            style: BS_PATTERN,
            hatch_style: 0,
            color_bgra: 0,
            bg_color_bgra: 0,
            bk_mode: OPAQUE,
            pattern_8x8,
            org_x,
            org_y,
        }
    }

    pub fn hatch(hatch_style: u32, fg_bgra: u32, bg_bgra: u32, bk_mode: u32) -> Self {
        Self {
            style: BS_HATCHED,
            hatch_style,
            color_bgra: fg_bgra,
            bg_color_bgra: bg_bgra,
            bk_mode,
            pattern_8x8: [0u32; GDI_BRUSH_PATTERN_LEN],
            org_x: 0,
            org_y: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GdiSurface {
    pub pixels: Vec<u32>,
    pub width: i32,
    pub height: i32,
    pub stride: i32,
}

impl GdiSurface {
    pub fn new(width: i32, height: i32, fill_bgra: u32) -> Self {
        let w = width.max(0);
        let h = height.max(0);
        let len = (w as usize).saturating_mul(h as usize);
        Self {
            pixels: vec![fill_bgra; len],
            width: w,
            height: h,
            stride: w,
        }
    }

    pub fn with_stride(width: i32, height: i32, stride: i32, fill_bgra: u32) -> Self {
        let w = width.max(0);
        let h = height.max(0);
        let s = stride.max(w);
        let len = (s as usize).saturating_mul(h as usize);
        Self {
            pixels: vec![fill_bgra; len],
            width: w,
            height: h,
            stride: s,
        }
    }

    #[inline]
    pub fn is_valid(&self) -> bool {
        if self.width <= 0 || self.height <= 0 || self.stride < self.width {
            return false;
        }
        let needed = (self.height as usize).saturating_mul(self.stride as usize);
        self.pixels.len() >= needed
    }

    #[inline]
    pub fn get(&self, x: i32, y: i32) -> u32 {
        self.pixels[(y as usize) * (self.stride as usize) + (x as usize)]
    }

    #[inline]
    pub fn set(&mut self, x: i32, y: i32, px: u32) {
        let idx = (y as usize) * (self.stride as usize) + (x as usize);
        self.pixels[idx] = px;
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClearTypeConfig {
    pub orientation: u32,
    pub contrast_gamma: u32,
    pub fir_weights: [u32; CLEARTYPE_FIR_TAPS],
    pub use_gamma: bool,
    pub gamma_lut: [u8; 256],
    pub inv_gamma_lut: [u8; 256],
}

impl ClearTypeConfig {
    pub fn new(orientation: u32, contrast_gamma: u32, use_gamma: bool) -> Self {
        let mut cfg = Self {
            orientation: if orientation == FE_FONTSMOOTHINGORIENTATIONBGR {
                FE_FONTSMOOTHINGORIENTATIONBGR
            } else {
                FE_FONTSMOOTHINGORIENTATIONRGB
            },
            contrast_gamma,
            fir_weights: [1, 2, 3, 2, 1],
            use_gamma,
            gamma_lut: [0u8; 256],
            inv_gamma_lut: [0u8; 256],
        };
        gdi_cleartype_rebuild_luts(&mut cfg);
        cfg
    }
}

impl Default for ClearTypeConfig {
    fn default() -> Self {
        Self::new(FE_FONTSMOOTHINGORIENTATIONRGB, CLEARTYPE_CONTRAST_DEFAULT, false)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClearTypeGlyph3x<'a> {
    pub alpha_3x: &'a [u8],
    pub width_px: i32,
    pub height_px: i32,
    pub subpixel_stride: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GdiDcState {
    pub clip_rect: GdiRect,
    pub has_clip: bool,
    pub stretch_blt_mode: u32,
    pub rop2: u32,
    pub bk_mode: u32,
    pub bk_color_ref: u32,
    pub text_color_ref: u32,
    pub brush: GdiBrush,
    pub cleartype: ClearTypeConfig,
    pub last_op_id: u32,
    pub last_rop3: u32,
    pub pixels_written: u64,
}

impl Default for GdiDcState {
    fn default() -> Self {
        Self {
            clip_rect: GdiRect::default(),
            has_clip: false,
            stretch_blt_mode: BLACKONWHITE,
            rop2: R2_COPYPEN,
            bk_mode: OPAQUE,
            bk_color_ref: gdi_make_colorref(255, 255, 255),
            text_color_ref: gdi_make_colorref(0, 0, 0),
            brush: GdiBrush::solid(0xFFFF_FFFF),
            cleartype: ClearTypeConfig::default(),
            last_op_id: 0,
            last_rop3: 0,
            pixels_written: 0,
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Pixel and COLORREF helpers                                                */
/* ------------------------------------------------------------------------- */

#[inline]
pub const fn gdi_pack_bgra(a: u8, r: u8, g: u8, b: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[inline]
pub const fn gdi_bgra_b(px: u32) -> u8 {
    (px & 0xFF) as u8
}

#[inline]
pub const fn gdi_bgra_g(px: u32) -> u8 {
    ((px >> 8) & 0xFF) as u8
}

#[inline]
pub const fn gdi_bgra_r(px: u32) -> u8 {
    ((px >> 16) & 0xFF) as u8
}

#[inline]
pub const fn gdi_bgra_a(px: u32) -> u8 {
    ((px >> 24) & 0xFF) as u8
}

#[inline]
pub const fn gdi_make_colorref(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

#[inline]
pub const fn gdi_colorref_to_bgra(colorref: u32, alpha: u8) -> u32 {
    let r = (colorref & 0xFF) as u8;
    let g = ((colorref >> 8) & 0xFF) as u8;
    let b = ((colorref >> 16) & 0xFF) as u8;
    gdi_pack_bgra(alpha, r, g, b)
}

#[inline]
pub const fn gdi_bgra_to_colorref(bgra: u32) -> u32 {
    gdi_make_colorref(gdi_bgra_r(bgra), gdi_bgra_g(bgra), gdi_bgra_b(bgra))
}

#[inline]
const fn gdi_div255_round(v: u32) -> u8 {
    let r = (v + 127) / 255;
    if r > 255 { 255 } else { r as u8 }
}

#[inline]
const fn gdi_clamp_u8(v: u32) -> u8 {
    if v > 255 { 255 } else { v as u8 }
}

#[inline]
const fn gdi_floor_mod8(v: i32) -> i32 {
    let m = v % 8;
    if m < 0 { m + 8 } else { m }
}

/* ------------------------------------------------------------------------- */
/* ROP3 truth-table logic (all 256 Win32 ternary raster operations)          */
/* ------------------------------------------------------------------------- */

#[inline]
pub const fn gdi_rop3_code_to_index(dw_rop: u32) -> u8 {
    ((dw_rop >> 16) & 0xFF) as u8
}

#[inline]
pub const fn gdi_rop3_needs_src(rop: u8) -> bool {
    ((((rop as u32) >> 2) ^ (rop as u32)) & 0x33) != 0
}

#[inline]
pub const fn gdi_rop3_needs_pat(rop: u8) -> bool {
    ((((rop as u32) >> 4) ^ (rop as u32)) & 0x0F) != 0
}

#[inline]
pub const fn gdi_rop3_needs_dst(rop: u8) -> bool {
    ((((rop as u32) >> 1) ^ (rop as u32)) & 0x55) != 0
}

#[inline]
pub const fn gdi_rop3_eval(rop: u8, pat: u32, src: u32, dst: u32) -> u32 {
    match rop {
        ROP3_IDX_BLACKNESS => 0x0000_0000,
        ROP3_IDX_NOTSRCERASE => !(src | dst),
        ROP3_IDX_NOTSRCCOPY => !src,
        ROP3_IDX_SRCERASE => src & !dst,
        ROP3_IDX_DSTINVERT => !dst,
        ROP3_IDX_PATINVERT => pat ^ dst,
        ROP3_IDX_SRCINVERT => src ^ dst,
        ROP3_IDX_SRCAND => src & dst,
        ROP3_IDX_MERGEPAINT => (!src) | dst,
        ROP3_IDX_MERGECOPY => pat & src,
        ROP3_IDX_SRCCOPY => src,
        ROP3_IDX_SRCPAINT => src | dst,
        ROP3_IDX_PATCOPY => pat,
        ROP3_IDX_PATPAINT => pat | (!src) | dst,
        ROP3_IDX_WHITENESS => 0xFFFF_FFFF,
        _ => {
            let mut res = 0u32;
            if (rop & 0x01) != 0 {
                res |= !pat & !src & !dst;
            }
            if (rop & 0x02) != 0 {
                res |= !pat & !src & dst;
            }
            if (rop & 0x04) != 0 {
                res |= !pat & src & !dst;
            }
            if (rop & 0x08) != 0 {
                res |= !pat & src & dst;
            }
            if (rop & 0x10) != 0 {
                res |= pat & !src & !dst;
            }
            if (rop & 0x20) != 0 {
                res |= pat & !src & dst;
            }
            if (rop & 0x40) != 0 {
                res |= pat & src & !dst;
            }
            if (rop & 0x80) != 0 {
                res |= pat & src & dst;
            }
            res
        }
    }
}

#[inline]
pub const fn gdi_rop2_eval(rop2: u32, pen: u32, dst: u32) -> u32 {
    match rop2 {
        R2_BLACK => 0x0000_0000,
        R2_NOTMERGEPEN => !(pen | dst),
        R2_MASKNOTPEN => (!pen) & dst,
        R2_NOTCOPYPEN => !pen,
        R2_MASKPENNOT => pen & (!dst),
        R2_NOT => !dst,
        R2_XORPEN => pen ^ dst,
        R2_NOTMASKPEN => !(pen & dst),
        R2_MASKPEN => pen & dst,
        R2_NOTXORPEN => !(pen ^ dst),
        R2_NOP => dst,
        R2_MERGENOTPEN => (!pen) | dst,
        R2_COPYPEN => pen,
        R2_MERGEPENNOT => pen | (!dst),
        R2_MERGEPEN => pen | dst,
        R2_WHITE => 0xFFFF_FFFF,
        _ => pen,
    }
}

/* ------------------------------------------------------------------------- */
/* Brush sampling (solid, hatch, and 8x8 pattern with SetBrushOrgEx)         */
/* ------------------------------------------------------------------------- */

#[inline]
const fn gdi_hatch_hit(hatch_style: u32, px: i32, py: i32) -> bool {
    match hatch_style {
        HS_HORIZONTAL => py == 0,
        HS_VERTICAL => px == 0,
        HS_FDIAGONAL => px == py,
        HS_BDIAGONAL => (px + py) == 7,
        HS_CROSS => (px == 0) || (py == 0),
        HS_DIAGCROSS => (px == py) || ((px + py) == 7),
        _ => false,
    }
}

pub fn gdi_brush_sample(brush: Option<&GdiBrush>, x: i32, y: i32, dst_px: u32) -> u32 {
    let Some(b) = brush else {
        return 0xFFFF_FFFF;
    };
    match b.style {
        BS_SOLID => b.color_bgra,
        BS_NULL => dst_px,
        BS_PATTERN => {
            let px = gdi_floor_mod8(x - b.org_x) as usize;
            let py = gdi_floor_mod8(y - b.org_y) as usize;
            b.pattern_8x8[py * 8 + px]
        }
        BS_HATCHED => {
            let px = gdi_floor_mod8(x - b.org_x);
            let py = gdi_floor_mod8(y - b.org_y);
            if gdi_hatch_hit(b.hatch_style, px, py) {
                b.color_bgra
            } else if b.bk_mode == TRANSPARENT {
                dst_px
            } else {
                b.bg_color_bgra
            }
        }
        _ => b.color_bgra,
    }
}

/* ------------------------------------------------------------------------- */
/* Deterministic integer gamma/contrast LUT for ClearType                    */
/* ------------------------------------------------------------------------- */

fn gdi_fixed_log2_q16(x_q16: u32) -> u32 {
    let mut neg_log = 0u32;
    let mut val = x_q16;
    if val == 0 {
        return 16 << 16;
    }
    while val < 32768 {
        val <<= 1;
        neg_log += 65536;
    }
    let mut bit = 15u32;
    loop {
        let sq = ((val as u64) * (val as u64) + 32768) >> 16;
        if sq < 32768 {
            neg_log += 1u32 << bit;
            val = (sq << 1) as u32;
        } else {
            val = sq as u32;
        }
        if bit == 0 {
            break;
        }
        bit -= 1;
    }
    neg_log
}

fn gdi_fixed_exp2_neg_q16(neg_y_q16: u32) -> u32 {
    let int_part = neg_y_q16 >> 16;
    let frac = neg_y_q16 & 0xFFFF;
    if int_part >= 16 {
        return 0;
    }
    const K_ROOTS: [u32; 16] = [
        46341, 55109, 60097, 62757, 64132, 64830, 65182, 65359,
        65447, 65492, 65514, 65525, 65530, 65533, 65535, 65535,
    ];
    let mut res = 65536u64;
    for (k, &root) in K_ROOTS.iter().enumerate() {
        if (frac & (1u32 << (15 - k))) != 0 {
            res = (res * (root as u64) + 32768) >> 16;
        }
    }
    if int_part > 0 {
        res = (res + (1u64 << (int_part - 1))) >> int_part;
    }
    res as u32
}

fn gdi_apply_gamma_u8(v: u8, num: u32, den: u32) -> u8 {
    if v == 0 {
        return 0;
    }
    if v == 255 {
        return 255;
    }
    if num == den {
        return v;
    }
    let x_q16 = ((v as u32) * 65536 + 127) / 255;
    let neg_log = gdi_fixed_log2_q16(x_q16);
    let scaled = ((neg_log as u64) * (num as u64) + ((den / 2) as u64)) / (den as u64);
    let y_q16 = gdi_fixed_exp2_neg_q16(scaled as u32);
    let out = (y_q16 * 255 + 32768) >> 16;
    gdi_clamp_u8(out)
}

pub fn gdi_cleartype_rebuild_luts(cfg: &mut ClearTypeConfig) {
    let g = cfg
        .contrast_gamma
        .clamp(CLEARTYPE_CONTRAST_MIN, CLEARTYPE_CONTRAST_MAX);
    cfg.contrast_gamma = g;

    for i in 0..256usize {
        cfg.gamma_lut[i] = gdi_apply_gamma_u8(i as u8, g, 1000);
        cfg.inv_gamma_lut[i] = gdi_apply_gamma_u8(i as u8, 1000, g);
    }
}

/* ------------------------------------------------------------------------- */
/* DC state configuration                                                    */
/* ------------------------------------------------------------------------- */

pub fn gdi_set_stretch_blt_mode(dc: &mut GdiDcState, mode: u32) -> u32 {
    if !(BLACKONWHITE..=MAXSTRETCHBLTMODE).contains(&mode) {
        return 0;
    }
    let prev = dc.stretch_blt_mode;
    dc.stretch_blt_mode = mode;
    prev
}

pub fn gdi_set_clip_rect(dc: &mut GdiDcState, left: i32, top: i32, right: i32, bottom: i32) {
    dc.clip_rect = GdiRect {
        left,
        top,
        right,
        bottom,
    };
    dc.has_clip = true;
}

pub fn gdi_clear_clip_rect(dc: &mut GdiDcState) {
    dc.has_clip = false;
}

pub fn gdi_set_brush_org_ex(dc: &mut GdiDcState, org_x: i32, org_y: i32) -> GdiPoint {
    let prev = GdiPoint {
        x: dc.brush.org_x,
        y: dc.brush.org_y,
    };
    dc.brush.org_x = org_x;
    dc.brush.org_y = org_y;
    prev
}

/* ------------------------------------------------------------------------- */
/* Clipping helper                                                           */
/* ------------------------------------------------------------------------- */

fn gdi_clip_rect_to_surface(
    dc: Option<&GdiDcState>,
    dst: &GdiSurface,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Option<GdiRect> {
    if w <= 0 || h <= 0 {
        return None;
    }
    let mut x0 = x.max(0);
    let mut y0 = y.max(0);
    let mut x1 = x.saturating_add(w).min(dst.width);
    let mut y1 = y.saturating_add(h).min(dst.height);

    if let Some(d) = dc
        && d.has_clip
    {
        x0 = x0.max(d.clip_rect.left);
        y0 = y0.max(d.clip_rect.top);
        x1 = x1.min(d.clip_rect.right);
        y1 = y1.min(d.clip_rect.bottom);
    }

    if x0 >= x1 || y0 >= y1 {
        return None;
    }
    Some(GdiRect {
        left: x0,
        top: y0,
        right: x1,
        bottom: y1,
    })
}

/* ------------------------------------------------------------------------- */
/* PatBlt                                                                    */
/* ------------------------------------------------------------------------- */

pub fn gdi_pat_blt(
    dc: Option<&mut GdiDcState>,
    dst: &mut GdiSurface,
    mut x: i32,
    mut y: i32,
    mut w: i32,
    mut h: i32,
    dw_rop: u32,
) -> bool {
    if !dst.is_valid() {
        return false;
    }
    if w < 0 {
        x += w;
        w = -w;
    }
    if h < 0 {
        y += h;
        h = -h;
    }
    let rop = gdi_rop3_code_to_index(dw_rop);
    if gdi_rop3_needs_src(rop) {
        return false;
    }

    let Some(clip) = gdi_clip_rect_to_surface(dc.as_deref(), dst, x, y, w, h) else {
        return true;
    };

    let needs_pat = gdi_rop3_needs_pat(rop);
    let needs_dst = gdi_rop3_needs_dst(rop);
    let brush = dc.as_deref().map(|d| &d.brush);
    let mut written = 0u64;

    for py in clip.top..clip.bottom {
        for px in clip.left..clip.right {
            let d = if needs_dst { dst.get(px, py) } else { 0 };
            let p = if needs_pat {
                gdi_brush_sample(brush, px, py, d)
            } else {
                0
            };
            let out = gdi_rop3_eval(rop, p, 0, d);
            dst.set(px, py, out);
            written += 1;
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_PATBLT;
        d.last_rop3 = dw_rop;
        d.pixels_written += written;
    }
    true
}

/* ------------------------------------------------------------------------- */
/* BitBlt (exact ROP3 + overlap-safe self-blt)                               */
/* ------------------------------------------------------------------------- */

pub fn gdi_bit_blt(
    dc: Option<&mut GdiDcState>,
    dst: &mut GdiSurface,
    dst_x: i32,
    dst_y: i32,
    w: i32,
    h: i32,
    src: Option<&GdiSurface>,
    src_x: i32,
    src_y: i32,
    dw_rop: u32,
) -> bool {
    if !dst.is_valid() {
        return false;
    }
    if w <= 0 || h <= 0 {
        return true;
    }

    let rop = gdi_rop3_code_to_index(dw_rop);
    let needs_src = gdi_rop3_needs_src(rop);
    let needs_pat = gdi_rop3_needs_pat(rop);
    let needs_dst = gdi_rop3_needs_dst(rop);

    if needs_src {
        match src {
            Some(s) if s.is_valid() => {}
            _ => return false,
        }
    }

    let Some(mut clip) = gdi_clip_rect_to_surface(dc.as_deref(), dst, dst_x, dst_y, w, h) else {
        return true;
    };

    if needs_src && let Some(s) = src {
        let dx_off = src_x - dst_x;
        let dy_off = src_y - dst_y;
        let sx0 = clip.left + dx_off;
        let sy0 = clip.top + dy_off;
        let sx1 = clip.right + dx_off;
        let sy1 = clip.bottom + dy_off;

        if sx0 < 0 {
            clip.left -= sx0;
        }
        if sy0 < 0 {
            clip.top -= sy0;
        }
        if sx1 > s.width {
            clip.right -= sx1 - s.width;
        }
        if sy1 > s.height {
            clip.bottom -= sy1 - s.height;
        }
        if clip.left >= clip.right || clip.top >= clip.bottom {
            return true;
        }
    }

    let brush = dc.as_deref().map(|d| &d.brush);
    let mut written = 0u64;

    for py in clip.top..clip.bottom {
        let sy = src_y + (py - dst_y);
        for px in clip.left..clip.right {
            let sx = src_x + (px - dst_x);
            let d = if needs_dst { dst.get(px, py) } else { 0 };
            let s = if needs_src {
                src.map_or(0, |surf| surf.get(sx, sy))
            } else {
                0
            };
            let p = if needs_pat {
                gdi_brush_sample(brush, px, py, d)
            } else {
                0
            };
            let out = gdi_rop3_eval(rop, p, s, d);
            dst.set(px, py, out);
            written += 1;
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_BITBLT;
        d.last_rop3 = dw_rop;
        d.pixels_written += written;
    }
    true
}

/// Overlap-safe self-blt on a single surface (mirrors `dst->pixels == src->pixels` in C11).
pub fn gdi_bit_blt_self(
    dc: Option<&mut GdiDcState>,
    surf: &mut GdiSurface,
    dst_x: i32,
    dst_y: i32,
    w: i32,
    h: i32,
    src_x: i32,
    src_y: i32,
    dw_rop: u32,
) -> bool {
    if !surf.is_valid() {
        return false;
    }
    if w <= 0 || h <= 0 {
        return true;
    }

    let rop = gdi_rop3_code_to_index(dw_rop);
    let needs_src = gdi_rop3_needs_src(rop);
    let needs_pat = gdi_rop3_needs_pat(rop);
    let needs_dst = gdi_rop3_needs_dst(rop);

    let Some(mut clip) = gdi_clip_rect_to_surface(dc.as_deref(), surf, dst_x, dst_y, w, h) else {
        return true;
    };

    if needs_src {
        let dx_off = src_x - dst_x;
        let dy_off = src_y - dst_y;
        let sx0 = clip.left + dx_off;
        let sy0 = clip.top + dy_off;
        let sx1 = clip.right + dx_off;
        let sy1 = clip.bottom + dy_off;

        if sx0 < 0 {
            clip.left -= sx0;
        }
        if sy0 < 0 {
            clip.top -= sy0;
        }
        if sx1 > surf.width {
            clip.right -= sx1 - surf.width;
        }
        if sy1 > surf.height {
            clip.bottom -= sy1 - surf.height;
        }
        if clip.left >= clip.right || clip.top >= clip.bottom {
            return true;
        }
    }

    let rev_y = needs_src && (dst_y > src_y);
    let rev_x = needs_src && (dst_y == src_y) && (dst_x > src_x);
    let cw = clip.right - clip.left;
    let ch = clip.bottom - clip.top;
    let brush = dc.as_deref().map(|d| &d.brush);
    let mut written = 0u64;

    for iy in 0..ch {
        let py = if rev_y {
            clip.bottom - 1 - iy
        } else {
            clip.top + iy
        };
        let sy = src_y + (py - dst_y);
        for ix in 0..cw {
            let px = if rev_x {
                clip.right - 1 - ix
            } else {
                clip.left + ix
            };
            let sx = src_x + (px - dst_x);

            let d = if needs_dst { surf.get(px, py) } else { 0 };
            let s = if needs_src { surf.get(sx, sy) } else { 0 };
            let p = if needs_pat {
                gdi_brush_sample(brush, px, py, d)
            } else {
                0
            };
            let out = gdi_rop3_eval(rop, p, s, d);
            surf.set(px, py, out);
            written += 1;
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_BITBLT;
        d.last_rop3 = dw_rop;
        d.pixels_written += written;
    }
    true
}

/* ------------------------------------------------------------------------- */
/* StretchBlt sampling helpers                                               */
/* ------------------------------------------------------------------------- */

fn gdi_sample_box_and(src: &GdiSurface, x0: i32, y0: i32, x1: i32, y1: i32) -> u32 {
    let mut acc = 0xFFFF_FFFFu32;
    for y in y0..y1 {
        for x in x0..x1 {
            acc &= src.get(x, y);
        }
    }
    acc
}

fn gdi_sample_box_or(src: &GdiSurface, x0: i32, y0: i32, x1: i32, y1: i32) -> u32 {
    let mut acc = 0x0000_0000u32;
    for y in y0..y1 {
        for x in x0..x1 {
            acc |= src.get(x, y);
        }
    }
    acc
}

fn gdi_sample_box_avg(src: &GdiSurface, x0: i32, y0: i32, x1: i32, y1: i32) -> u32 {
    let mut sum_a = 0u64;
    let mut sum_r = 0u64;
    let mut sum_g = 0u64;
    let mut sum_b = 0u64;
    let mut count = 0u64;

    for y in y0..y1 {
        for x in x0..x1 {
            let px = src.get(x, y);
            sum_a += gdi_bgra_a(px) as u64;
            sum_r += gdi_bgra_r(px) as u64;
            sum_g += gdi_bgra_g(px) as u64;
            sum_b += gdi_bgra_b(px) as u64;
            count += 1;
        }
    }
    if count == 0 {
        return 0;
    }
    let half = count / 2;
    gdi_pack_bgra(
        ((sum_a + half) / count) as u8,
        ((sum_r + half) / count) as u8,
        ((sum_g + half) / count) as u8,
        ((sum_b + half) / count) as u8,
    )
}

#[allow(clippy::too_many_arguments)]
fn gdi_sample_bilinear(
    src: &GdiSurface,
    src_left: i32,
    src_top: i32,
    src_w: i32,
    src_h: i32,
    dst_i: i32,
    dst_j: i32,
    dst_w: i32,
    dst_h: i32,
    flip_x: bool,
    flip_y: bool,
) -> u32 {
    let u_den = 2i64 * (dst_w as i64);
    let v_den = 2i64 * (dst_h as i64);
    let max_u = ((src_w - 1) as i64) * u_den;
    let max_v = ((src_h - 1) as i64) * v_den;

    let mut u_num = ((2 * dst_i + 1) as i64) * (src_w as i64) - (dst_w as i64);
    let mut v_num = ((2 * dst_j + 1) as i64) * (src_h as i64) - (dst_h as i64);

    u_num = u_num.clamp(0, max_u);
    v_num = v_num.clamp(0, max_v);

    if flip_x {
        u_num = max_u - u_num;
    }
    if flip_y {
        v_num = max_v - v_num;
    }

    let x0 = (u_num / u_den) as i32;
    let y0 = (v_num / v_den) as i32;
    let x1 = if x0 + 1 < src_w { x0 + 1 } else { x0 };
    let y1 = if y0 + 1 < src_h { y0 + 1 } else { y0 };

    let fx = (((u_num % u_den) * 256) / u_den) as u32;
    let fy = (((v_num % v_den) * 256) / v_den) as u32;
    let ifx = 256 - fx;
    let ify = 256 - fy;

    let sx0 = (src_left + x0).clamp(0, src.width - 1);
    let sy0 = (src_top + y0).clamp(0, src.height - 1);
    let sx1 = (src_left + x1).clamp(0, src.width - 1);
    let sy1 = (src_top + y1).clamp(0, src.height - 1);

    let p00 = src.get(sx0, sy0);
    let p10 = src.get(sx1, sy0);
    let p01 = src.get(sx0, sy1);
    let p11 = src.get(sx1, sy1);

    let w00 = ifx * ify;
    let w10 = fx * ify;
    let w01 = ifx * fy;
    let w11 = fx * fy;

    let a = ((gdi_bgra_a(p00) as u32) * w00
        + (gdi_bgra_a(p10) as u32) * w10
        + (gdi_bgra_a(p01) as u32) * w01
        + (gdi_bgra_a(p11) as u32) * w11
        + 32768)
        >> 16;
    let r = ((gdi_bgra_r(p00) as u32) * w00
        + (gdi_bgra_r(p10) as u32) * w10
        + (gdi_bgra_r(p01) as u32) * w01
        + (gdi_bgra_r(p11) as u32) * w11
        + 32768)
        >> 16;
    let g = ((gdi_bgra_g(p00) as u32) * w00
        + (gdi_bgra_g(p10) as u32) * w10
        + (gdi_bgra_g(p01) as u32) * w01
        + (gdi_bgra_g(p11) as u32) * w11
        + 32768)
        >> 16;
    let b = ((gdi_bgra_b(p00) as u32) * w00
        + (gdi_bgra_b(p10) as u32) * w10
        + (gdi_bgra_b(p01) as u32) * w01
        + (gdi_bgra_b(p11) as u32) * w11
        + 32768)
        >> 16;

    gdi_pack_bgra(
        gdi_clamp_u8(a),
        gdi_clamp_u8(r),
        gdi_clamp_u8(g),
        gdi_clamp_u8(b),
    )
}

fn gdi_map_src_span(
    dst_idx: i32,
    abs_dst: i32,
    src_origin: i32,
    abs_src: i32,
    surf_limit: i32,
    flip: bool,
) -> (i32, i32) {
    let eff_i = if flip { abs_dst - 1 - dst_idx } else { dst_idx };
    let mut lo = src_origin + (((eff_i as i64) * (abs_src as i64)) / (abs_dst as i64)) as i32;
    let mut hi = src_origin + ((((eff_i + 1) as i64) * (abs_src as i64)) / (abs_dst as i64)) as i32;
    if hi <= lo {
        hi = lo + 1;
    }
    lo = lo.clamp(0, surf_limit - 1);
    if hi <= lo {
        hi = lo + 1;
    }
    hi = hi.min(surf_limit);
    (lo, hi)
}

/* ------------------------------------------------------------------------- */
/* StretchBlt                                                                */
/* ------------------------------------------------------------------------- */

#[allow(clippy::too_many_arguments)]
pub fn gdi_stretch_blt(
    dc: Option<&mut GdiDcState>,
    dst: &mut GdiSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src: Option<&GdiSurface>,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    dw_rop: u32,
) -> bool {
    if !dst.is_valid() {
        return false;
    }
    if dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
        return true;
    }

    let rop = gdi_rop3_code_to_index(dw_rop);
    let needs_src = gdi_rop3_needs_src(rop);
    let needs_pat = gdi_rop3_needs_pat(rop);
    let needs_dst = gdi_rop3_needs_dst(rop);

    if needs_src {
        match src {
            Some(s) if s.is_valid() => {}
            _ => return false,
        }
    }

    let flip_x = (dst_w < 0) != (src_w < 0);
    let flip_y = (dst_h < 0) != (src_h < 0);

    let norm_dst_x = if dst_w < 0 { dst_x + dst_w } else { dst_x };
    let norm_dst_y = if dst_h < 0 { dst_y + dst_h } else { dst_y };
    let abs_dst_w = dst_w.abs();
    let abs_dst_h = dst_h.abs();

    let norm_src_x = if src_w < 0 { src_x + src_w } else { src_x };
    let norm_src_y = if src_h < 0 { src_y + src_h } else { src_y };
    let abs_src_w = src_w.abs();
    let abs_src_h = src_h.abs();

    if !flip_x && !flip_y && abs_dst_w == abs_src_w && abs_dst_h == abs_src_h {
        return gdi_bit_blt(
            dc, dst, norm_dst_x, norm_dst_y, abs_dst_w, abs_dst_h, src, norm_src_x, norm_src_y,
            dw_rop,
        );
    }

    let Some(clip) =
        gdi_clip_rect_to_surface(dc.as_deref(), dst, norm_dst_x, norm_dst_y, abs_dst_w, abs_dst_h)
    else {
        return true;
    };

    let mode = dc.as_deref().map_or(BLACKONWHITE, |d| d.stretch_blt_mode);
    let brush = dc.as_deref().map(|d| &d.brush);
    let minifying = (abs_src_w > abs_dst_w) || (abs_src_h > abs_dst_h);
    let mut written = 0u64;

    for py in clip.top..clip.bottom {
        let dj = py - norm_dst_y;
        let (sy0, sy1) = if needs_src && let Some(s) = src {
            gdi_map_src_span(dj, abs_dst_h, norm_src_y, abs_src_h, s.height, flip_y)
        } else {
            (0, 1)
        };

        for px in clip.left..clip.right {
            let di = px - norm_dst_x;
            let s_px = if needs_src && let Some(s) = src {
                let (sx0, sx1) =
                    gdi_map_src_span(di, abs_dst_w, norm_src_x, abs_src_w, s.width, flip_x);
                match mode {
                    BLACKONWHITE => {
                        if minifying && ((sx1 - sx0) > 1 || (sy1 - sy0) > 1) {
                            gdi_sample_box_and(s, sx0, sy0, sx1, sy1)
                        } else {
                            s.get(sx0, sy0)
                        }
                    }
                    WHITEONBLACK => {
                        if minifying && ((sx1 - sx0) > 1 || (sy1 - sy0) > 1) {
                            gdi_sample_box_or(s, sx0, sy0, sx1, sy1)
                        } else {
                            s.get(sx0, sy0)
                        }
                    }
                    HALFTONE => {
                        if minifying && ((sx1 - sx0) > 1 || (sy1 - sy0) > 1) {
                            gdi_sample_box_avg(s, sx0, sy0, sx1, sy1)
                        } else {
                            gdi_sample_bilinear(
                                s, norm_src_x, norm_src_y, abs_src_w, abs_src_h, di, dj,
                                abs_dst_w, abs_dst_h, flip_x, flip_y,
                            )
                        }
                    }
                    _ => s.get(sx0, sy0),
                }
            } else {
                0
            };

            let d = if needs_dst { dst.get(px, py) } else { 0 };
            let p = if needs_pat {
                gdi_brush_sample(brush, px, py, d)
            } else {
                0
            };
            let out = gdi_rop3_eval(rop, p, s_px, d);
            dst.set(px, py, out);
            written += 1;
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_STRETCHBLT;
        d.last_rop3 = dw_rop;
        d.pixels_written += written;
    }
    true
}

/* ------------------------------------------------------------------------- */
/* AlphaBlend (GdiAlphaBlend, AC_SRC_OVER + AC_SRC_ALPHA premultiplied)      */
/* ------------------------------------------------------------------------- */

pub const fn gdi_alpha_blend_pixel(src_px: u32, dst_px: u32, ftn: GdiBlendFunction) -> u32 {
    let sca = ftn.source_constant_alpha as u32;
    if sca == 0 {
        return dst_px;
    }

    let sr = gdi_bgra_r(src_px) as u32;
    let sg = gdi_bgra_g(src_px) as u32;
    let sb = gdi_bgra_b(src_px) as u32;
    let sa = gdi_bgra_a(src_px) as u32;

    let dr = gdi_bgra_r(dst_px) as u32;
    let dg = gdi_bgra_g(dst_px) as u32;
    let db = gdi_bgra_b(dst_px) as u32;
    let da = gdi_bgra_a(dst_px) as u32;

    if (ftn.alpha_format & AC_SRC_ALPHA) != 0 {
        let sr_p = if sca == 255 { sr } else { gdi_div255_round(sr * sca) as u32 };
        let sg_p = if sca == 255 { sg } else { gdi_div255_round(sg * sca) as u32 };
        let sb_p = if sca == 255 { sb } else { gdi_div255_round(sb * sca) as u32 };
        let sa_p = if sca == 255 { sa } else { gdi_div255_round(sa * sca) as u32 };

        let inv_a = 255 - sa_p;
        let out_r = gdi_clamp_u8(sr_p + (gdi_div255_round(dr * inv_a) as u32));
        let out_g = gdi_clamp_u8(sg_p + (gdi_div255_round(dg * inv_a) as u32));
        let out_b = gdi_clamp_u8(sb_p + (gdi_div255_round(db * inv_a) as u32));
        let out_a = gdi_clamp_u8(sa_p + (gdi_div255_round(da * inv_a) as u32));
        gdi_pack_bgra(out_a, out_r, out_g, out_b)
    } else {
        let inv_a = 255 - sca;
        let out_r = gdi_div255_round(sr * sca + dr * inv_a);
        let out_g = gdi_div255_round(sg * sca + dg * inv_a);
        let out_b = gdi_div255_round(sb * sca + db * inv_a);
        let out_a = gdi_div255_round(sa * sca + da * inv_a);
        gdi_pack_bgra(out_a, out_r, out_g, out_b)
    }
}

pub const fn gdi_premultiply_bgra(straight_bgra: u32) -> u32 {
    let a = gdi_bgra_a(straight_bgra) as u32;
    let r = gdi_div255_round((gdi_bgra_r(straight_bgra) as u32) * a);
    let g = gdi_div255_round((gdi_bgra_g(straight_bgra) as u32) * a);
    let b = gdi_div255_round((gdi_bgra_b(straight_bgra) as u32) * a);
    gdi_pack_bgra(a as u8, r, g, b)
}

#[allow(clippy::too_many_arguments)]
pub fn gdi_alpha_blend(
    dc: Option<&mut GdiDcState>,
    dst: &mut GdiSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src: &GdiSurface,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    ftn: GdiBlendFunction,
) -> bool {
    if !dst.is_valid() || !src.is_valid() {
        return false;
    }
    if ftn.blend_op != AC_SRC_OVER
        || ftn.blend_flags != 0
        || (ftn.alpha_format & !AC_SRC_ALPHA) != 0
    {
        return false;
    }
    if dst_w < 0 || dst_h < 0 || src_w < 0 || src_h < 0 {
        return false;
    }
    if dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
        return true;
    }
    if src_x < 0 || src_y < 0 || src_x + src_w > src.width || src_y + src_h > src.height {
        return false;
    }

    let Some(clip) = gdi_clip_rect_to_surface(dc.as_deref(), dst, dst_x, dst_y, dst_w, dst_h) else {
        return true;
    };

    if ftn.source_constant_alpha == 0 {
        if let Some(d) = dc {
            d.last_op_id = ID_BLT_OP_ALPHABLEND;
        }
        return true;
    }

    let mut written = 0u64;
    for py in clip.top..clip.bottom {
        let dj = py - dst_y;
        let sy = src_y + (((dj as i64) * (src_h as i64)) / (dst_h as i64)) as i32;
        for px in clip.left..clip.right {
            let di = px - dst_x;
            let sx = src_x + (((di as i64) * (src_w as i64)) / (dst_w as i64)) as i32;
            let s = src.get(sx, sy);
            let d = dst.get(px, py);
            let out = gdi_alpha_blend_pixel(s, d, ftn);
            dst.set(px, py, out);
            written += 1;
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_ALPHABLEND;
        d.pixels_written += written;
    }
    true
}

/* ------------------------------------------------------------------------- */
/* TransparentBlt (GdiTransparentBlt)                                        */
/* ------------------------------------------------------------------------- */

#[allow(clippy::too_many_arguments)]
pub fn gdi_transparent_blt(
    dc: Option<&mut GdiDcState>,
    dst: &mut GdiSurface,
    dst_x: i32,
    dst_y: i32,
    dst_w: i32,
    dst_h: i32,
    src: &GdiSurface,
    src_x: i32,
    src_y: i32,
    src_w: i32,
    src_h: i32,
    cr_transparent: u32,
) -> bool {
    if !dst.is_valid() || !src.is_valid() {
        return false;
    }
    if dst_w < 0 || dst_h < 0 || src_w < 0 || src_h < 0 {
        return false;
    }
    if dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
        return true;
    }
    if src_x < 0 || src_y < 0 || src_x + src_w > src.width || src_y + src_h > src.height {
        return false;
    }

    let Some(clip) = gdi_clip_rect_to_surface(dc.as_deref(), dst, dst_x, dst_y, dst_w, dst_h) else {
        return true;
    };

    let key_rgb = gdi_colorref_to_bgra(cr_transparent, 0) & 0x00FF_FFFF;
    let mut written = 0u64;

    for py in clip.top..clip.bottom {
        let dj = py - dst_y;
        let sy = src_y + (((dj as i64) * (src_h as i64)) / (dst_h as i64)) as i32;
        for px in clip.left..clip.right {
            let di = px - dst_x;
            let sx = src_x + (((di as i64) * (src_w as i64)) / (dst_w as i64)) as i32;
            let s = src.get(sx, sy);
            if (s & 0x00FF_FFFF) != key_rgb {
                dst.set(px, py, s);
                written += 1;
            }
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_TRANSPARENTBLT;
        d.pixels_written += written;
    }
    true
}

/* ------------------------------------------------------------------------- */
/* ClearType 5-tap FIR filter and subpixel glyph blending                    */
/* ------------------------------------------------------------------------- */

pub fn gdi_cleartype_filter_row_5tap(
    in_subpixels: &[u8],
    out_subpixels: &mut [u8],
    weights: Option<&[u32; CLEARTYPE_FIR_TAPS]>,
) {
    let n = in_subpixels.len().min(out_subpixels.len());
    if n == 0 {
        return;
    }
    let w = weights.copied().unwrap_or([1, 2, 3, 2, 1]);
    let w_sum = w[0] + w[1] + w[2] + w[3] + w[4];
    if w_sum == 0 {
        out_subpixels[..n].copy_from_slice(&in_subpixels[..n]);
        return;
    }
    let half = w_sum / 2;

    for i in 0..n {
        let s0 = if i >= 2 { in_subpixels[i - 2] as u32 } else { 0 };
        let s1 = if i >= 1 { in_subpixels[i - 1] as u32 } else { 0 };
        let s2 = in_subpixels[i] as u32;
        let s3 = if i + 1 < n { in_subpixels[i + 1] as u32 } else { 0 };
        let s4 = if i + 2 < n { in_subpixels[i + 2] as u32 } else { 0 };

        let acc = s0 * w[0] + s1 * w[1] + s2 * w[2] + s3 * w[3] + s4 * w[4];
        out_subpixels[i] = gdi_clamp_u8((acc + half) / w_sum);
    }
}

fn gdi_cleartype_blend_channel(
    fg: u8,
    bg: u8,
    cov: u8,
    cfg: Option<&ClearTypeConfig>,
) -> u8 {
    if cov == 0 {
        return bg;
    }
    if cov == 255 {
        return fg;
    }
    if let Some(c) = cfg
        && c.use_gamma
    {
        let fg_lin = c.gamma_lut[fg as usize] as u32;
        let bg_lin = c.gamma_lut[bg as usize] as u32;
        let cv = cov as u32;
        let blended_lin = gdi_div255_round(fg_lin * cv + bg_lin * (255 - cv));
        c.inv_gamma_lut[blended_lin as usize]
    } else {
        let cv = cov as u32;
        gdi_div255_round((fg as u32) * cv + (bg as u32) * (255 - cv))
    }
}

pub fn gdi_cleartype_blend_pixel(
    fg_bgra: u32,
    dst_bgra: u32,
    sub0_cov: u8,
    sub1_cov: u8,
    sub2_cov: u8,
    cfg: Option<&ClearTypeConfig>,
) -> u32 {
    let is_bgr = cfg.is_some_and(|c| c.orientation == FE_FONTSMOOTHINGORIENTATIONBGR);
    let r_cov = if is_bgr { sub2_cov } else { sub0_cov };
    let g_cov = sub1_cov;
    let b_cov = if is_bgr { sub0_cov } else { sub2_cov };

    let out_r = gdi_cleartype_blend_channel(gdi_bgra_r(fg_bgra), gdi_bgra_r(dst_bgra), r_cov, cfg);
    let out_g = gdi_cleartype_blend_channel(gdi_bgra_g(fg_bgra), gdi_bgra_g(dst_bgra), g_cov, cfg);
    let out_b = gdi_cleartype_blend_channel(gdi_bgra_b(fg_bgra), gdi_bgra_b(dst_bgra), b_cov, cfg);
    let out_a = gdi_bgra_a(dst_bgra);
    gdi_pack_bgra(out_a, out_r, out_g, out_b)
}

pub fn gdi_cleartype_draw_glyph_3x(
    dc: Option<&mut GdiDcState>,
    dst: &mut GdiSurface,
    dst_x: i32,
    dst_y: i32,
    glyph: &ClearTypeGlyph3x<'_>,
    fg_color_ref: u32,
) -> bool {
    if !dst.is_valid() {
        return false;
    }
    if glyph.width_px <= 0 || glyph.height_px <= 0 {
        return true;
    }
    let sub_w = (glyph.width_px as usize) * 3;
    let stride = glyph.subpixel_stride as usize;
    if glyph.subpixel_stride < (sub_w as i32)
        || glyph.alpha_3x.len() < (glyph.height_px as usize) * stride
    {
        return false;
    }

    let Some(clip) = gdi_clip_rect_to_surface(
        dc.as_deref(),
        dst,
        dst_x,
        dst_y,
        glyph.width_px,
        glyph.height_px,
    ) else {
        return true;
    };

    let cfg = dc.as_deref().map(|d| &d.cleartype);
    let weights = cfg.map(|c| &c.fir_weights);
    let fg_bgra = gdi_colorref_to_bgra(fg_color_ref, 255);
    let mut scratch = vec![0u8; sub_w];
    let mut written = 0u64;

    for py in clip.top..clip.bottom {
        let gy = (py - dst_y) as usize;
        let row_start = gy * stride;
        let src_row = &glyph.alpha_3x[row_start..row_start + sub_w];
        gdi_cleartype_filter_row_5tap(src_row, &mut scratch, weights);

        for px in clip.left..clip.right {
            let gx = (px - dst_x) as usize;
            let base = gx * 3;
            let s0 = scratch[base];
            let s1 = scratch[base + 1];
            let s2 = scratch[base + 2];

            if (s0 | s1 | s2) == 0 {
                continue;
            }
            let d = dst.get(px, py);
            let out = gdi_cleartype_blend_pixel(fg_bgra, d, s0, s1, s2, cfg);
            dst.set(px, py, out);
            written += 1;
        }
    }

    if let Some(d) = dc {
        d.last_op_id = ID_BLT_OP_CLEARTYPE;
        d.pixels_written += written;
    }
    true
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rop3_all_256_truth_table_exact() {
        // Test bit-parallel evaluation for every single 8-bit ROP3 index (0..=255)
        // against the explicit bit-by-bit truth table on all 8 (P, S, D) triples.
        for rop in 0u8..=255u8 {
            let mut pat = 0u32;
            let mut src = 0u32;
            let mut dst = 0u32;
            let mut expected = 0u32;
            for combo in 0u32..8u32 {
                let p_bit = (combo >> 2) & 1;
                let s_bit = (combo >> 1) & 1;
                let d_bit = combo & 1;
                pat |= p_bit << combo;
                src |= s_bit << combo;
                dst |= d_bit << combo;
                let out_bit = ((rop as u32) >> combo) & 1;
                expected |= out_bit << combo;
            }
            let actual = gdi_rop3_eval(rop, pat, src, dst) & 0xFF;
            assert_eq!(actual, expected, "ROP3 0x{rop:02X} mismatch");
        }
    }

    #[test]
    fn rop3_named_codes_and_dependencies() {
        assert_eq!(gdi_rop3_code_to_index(SRCCOPY), ROP3_IDX_SRCCOPY);
        assert_eq!(gdi_rop3_code_to_index(SRCINVERT), ROP3_IDX_SRCINVERT);
        assert_eq!(gdi_rop3_code_to_index(PATCOPY), ROP3_IDX_PATCOPY);
        assert_eq!(gdi_rop3_code_to_index(MERGECOPY), ROP3_IDX_MERGECOPY);
        assert_eq!(gdi_rop3_code_to_index(DSTINVERT), ROP3_IDX_DSTINVERT);

        assert!(gdi_rop3_needs_src(ROP3_IDX_SRCCOPY));
        assert!(!gdi_rop3_needs_pat(ROP3_IDX_SRCCOPY));
        assert!(!gdi_rop3_needs_dst(ROP3_IDX_SRCCOPY));

        assert!(gdi_rop3_needs_src(ROP3_IDX_SRCINVERT));
        assert!(gdi_rop3_needs_dst(ROP3_IDX_SRCINVERT));
        assert!(!gdi_rop3_needs_pat(ROP3_IDX_SRCINVERT));

        assert!(gdi_rop3_needs_pat(ROP3_IDX_PATCOPY));
        assert!(!gdi_rop3_needs_src(ROP3_IDX_PATCOPY));
        assert!(!gdi_rop3_needs_dst(ROP3_IDX_PATCOPY));

        assert!(gdi_rop3_needs_pat(ROP3_IDX_MERGECOPY));
        assert!(gdi_rop3_needs_src(ROP3_IDX_MERGECOPY));
        assert!(!gdi_rop3_needs_dst(ROP3_IDX_MERGECOPY));

        assert!(gdi_rop3_needs_dst(ROP3_IDX_DSTINVERT));
        assert!(!gdi_rop3_needs_src(ROP3_IDX_DSTINVERT));
        assert!(!gdi_rop3_needs_pat(ROP3_IDX_DSTINVERT));
    }

    #[test]
    fn bitblt_srccopy_srcinvert_patcopy_mergecopy_dstinvert() {
        let mut dc = GdiDcState::default();
        let mut dst = GdiSurface::new(4, 4, 0xFF11_2233);
        let mut src = GdiSurface::new(4, 4, 0xFFAA_BBCC);
        src.set(1, 1, 0xFF12_3456);

        // SRCCOPY
        assert!(gdi_bit_blt(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            4,
            4,
            Some(&src),
            0,
            0,
            SRCCOPY
        ));
        assert_eq!(dst.get(0, 0), 0xFFAA_BBCC);
        assert_eq!(dst.get(1, 1), 0xFF12_3456);
        assert_eq!(dc.last_op_id, ID_BLT_OP_BITBLT);

        // DSTINVERT (~D)
        assert!(gdi_bit_blt(
            Some(&mut dc),
            &mut dst,
            1,
            1,
            1,
            1,
            None,
            0,
            0,
            DSTINVERT
        ));
        assert_eq!(dst.get(1, 1), !0xFF12_3456);

        // SRCINVERT twice restores destination
        let before = dst.get(0, 0);
        assert!(gdi_bit_blt(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            2,
            2,
            Some(&src),
            0,
            0,
            SRCINVERT
        ));
        assert_eq!(dst.get(0, 0), before ^ 0xFFAA_BBCC);
        assert!(gdi_bit_blt(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            2,
            2,
            Some(&src),
            0,
            0,
            SRCINVERT
        ));
        assert_eq!(dst.get(0, 0), before);

        // PATCOPY with solid brush
        dc.brush = GdiBrush::solid(0xFF0F_F00F);
        assert!(gdi_bit_blt(
            Some(&mut dc),
            &mut dst,
            2,
            2,
            2,
            2,
            None,
            0,
            0,
            PATCOPY
        ));
        assert_eq!(dst.get(2, 2), 0xFF0F_F00F);
        assert_eq!(dst.get(3, 3), 0xFF0F_F00F);

        // MERGECOPY (P & S)
        dc.brush = GdiBrush::solid(0xFFFF_00FF);
        assert!(gdi_bit_blt(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            2,
            2,
            Some(&src),
            0,
            0,
            MERGECOPY
        ));
        assert_eq!(dst.get(0, 0), 0xFFFF_00FF & 0xFFAA_BBCC);
        assert_eq!(dst.get(1, 1), 0xFFFF_00FF & 0xFF12_3456);
    }

    #[test]
    fn bitblt_self_overlap_all_four_directions() {
        // Test scrolling down, up, right, left on the same surface with SRCCOPY.
        let make_grid = || {
            let mut s = GdiSurface::new(6, 6, 0);
            for y in 0..6 {
                for x in 0..6 {
                    s.set(x, y, ((y as u32) << 8) | (x as u32));
                }
            }
            s
        };

        // Scroll down (dst_y > src_y)
        let mut s = make_grid();
        assert!(gdi_bit_blt_self(None, &mut s, 0, 1, 6, 4, 0, 0, SRCCOPY));
        for y in 1..5 {
            for x in 0..6 {
                assert_eq!(s.get(x, y), (((y - 1) as u32) << 8) | (x as u32));
            }
        }

        // Scroll up (dst_y < src_y)
        let mut s = make_grid();
        assert!(gdi_bit_blt_self(None, &mut s, 0, 0, 6, 4, 0, 2, SRCCOPY));
        for y in 0..4 {
            for x in 0..6 {
                assert_eq!(s.get(x, y), (((y + 2) as u32) << 8) | (x as u32));
            }
        }

        // Scroll right (dst_y == src_y, dst_x > src_x)
        let mut s = make_grid();
        assert!(gdi_bit_blt_self(None, &mut s, 2, 0, 4, 6, 0, 0, SRCCOPY));
        for y in 0..6 {
            for x in 2..6 {
                assert_eq!(s.get(x, y), ((y as u32) << 8) | ((x - 2) as u32));
            }
        }

        // Scroll left (dst_y == src_y, dst_x < src_x)
        let mut s = make_grid();
        assert!(gdi_bit_blt_self(None, &mut s, 0, 0, 4, 6, 2, 0, SRCCOPY));
        for y in 0..6 {
            for x in 0..4 {
                assert_eq!(s.get(x, y), ((y as u32) << 8) | ((x + 2) as u32));
            }
        }
    }

    #[test]
    fn patblt_pattern_brush_org_and_clipping() {
        let mut dc = GdiDcState::default();
        let mut pat = [0xFF00_0000u32; GDI_BRUSH_PATTERN_LEN];
        pat[0] = 0xFFFF_0000; // (0, 0) in 8x8 tile is red
        pat[9] = 0xFF00_FF00; // (1, 1) in 8x8 tile is green
        dc.brush = GdiBrush::pattern(pat, 0, 0);
        let prev_org = gdi_set_brush_org_ex(&mut dc, 2, 3);
        assert_eq!(prev_org, GdiPoint { x: 0, y: 0 });
        gdi_set_clip_rect(&mut dc, 1, 1, 5, 5);

        let mut dst = GdiSurface::new(8, 8, 0xFF11_1111);
        // PatBlt rejects source-requiring ROP3
        assert!(!gdi_pat_blt(Some(&mut dc), &mut dst, 0, 0, 8, 8, SRCCOPY));
        // Negative width/height normalizes to (0,0)-(8,8), clipped to (1,1)-(5,5)
        assert!(gdi_pat_blt(Some(&mut dc), &mut dst, 8, 8, -8, -8, PATCOPY));

        assert_eq!(dst.get(0, 0), 0xFF11_1111); // outside clip
        assert_eq!(dst.get(2, 3), 0xFFFF_0000); // (2-2, 3-3) mod 8 = (0, 0)
        assert_eq!(dst.get(3, 4), 0xFF00_FF00); // (3-2, 4-3) mod 8 = (1, 1)
    }

    #[test]
    fn stretchblt_modes_and_mirroring() {
        // 4x2 source with a 1-pixel black column on white for BLACKONWHITE,
        // and a 1-pixel white column on black for WHITEONBLACK.
        let mut src_bw = GdiSurface::new(4, 2, 0xFFFF_FFFF);
        src_bw.set(1, 0, 0xFF00_0000);
        src_bw.set(1, 1, 0xFF00_0000);

        let mut dc = GdiDcState::default();
        let mut dst = GdiSurface::new(2, 1, 0);

        // BLACKONWHITE preserves the black column when shrinking 4x2 -> 2x1
        assert_eq!(gdi_set_stretch_blt_mode(&mut dc, BLACKONWHITE), BLACKONWHITE);
        assert!(gdi_stretch_blt(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            2,
            1,
            Some(&src_bw),
            0,
            0,
            4,
            2,
            SRCCOPY
        ));
        assert_eq!(dst.get(0, 0), 0xFF00_0000);
        assert_eq!(dst.get(1, 0), 0xFFFF_FFFF);

        // WHITEONBLACK preserves white on black when shrinking 4x2 -> 2x1
        let mut src_wb = GdiSurface::new(4, 2, 0xFF00_0000);
        src_wb.set(3, 1, 0xFFFF_FFFF);
        assert_eq!(gdi_set_stretch_blt_mode(&mut dc, WHITEONBLACK), BLACKONWHITE);
        assert!(gdi_stretch_blt(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            2,
            1,
            Some(&src_wb),
            0,
            0,
            4,
            2,
            SRCCOPY
        ));
        assert_eq!(dst.get(0, 0), 0xFF00_0000);
        assert_eq!(dst.get(1, 0), 0xFFFF_FFFF);

        // HALFTONE minification averages pixels in each 2x2 block
        let mut src_ht = GdiSurface::new(2, 2, 0);
        src_ht.set(0, 0, gdi_pack_bgra(255, 0, 0, 0));
        src_ht.set(1, 0, gdi_pack_bgra(255, 100, 200, 40));
        src_ht.set(0, 1, gdi_pack_bgra(255, 100, 0, 40));
        src_ht.set(1, 1, gdi_pack_bgra(255, 200, 200, 80));
        let mut dst_1x1 = GdiSurface::new(1, 1, 0);
        assert_eq!(gdi_set_stretch_blt_mode(&mut dc, HALFTONE), WHITEONBLACK);
        assert!(gdi_stretch_blt(
            Some(&mut dc),
            &mut dst_1x1,
            0,
            0,
            1,
            1,
            Some(&src_ht),
            0,
            0,
            2,
            2,
            SRCCOPY
        ));
        assert_eq!(dst_1x1.get(0, 0), gdi_pack_bgra(255, 100, 100, 40));

        // Horizontal flip via negative dst_w
        let mut src_row = GdiSurface::new(3, 1, 0);
        src_row.set(0, 0, 0xFFFF_0000);
        src_row.set(1, 0, 0xFF00_FF00);
        src_row.set(2, 0, 0xFF00_00FF);
        let mut dst_flip = GdiSurface::new(3, 1, 0);
        gdi_set_stretch_blt_mode(&mut dc, COLORONCOLOR);
        assert!(gdi_stretch_blt(
            Some(&mut dc),
            &mut dst_flip,
            3,
            0,
            -3,
            1,
            Some(&src_row),
            0,
            0,
            3,
            1,
            SRCCOPY
        ));
        assert_eq!(dst_flip.get(0, 0), 0xFF00_00FF);
        assert_eq!(dst_flip.get(1, 0), 0xFF00_FF00);
        assert_eq!(dst_flip.get(2, 0), 0xFFFF_0000);
    }

    #[test]
    fn alphablend_ac_src_alpha_premul_and_validation() {
        let mut dc = GdiDcState::default();
        // Straight 50% red: alpha=128, r=200 -> premul r = round(200*128/255) = 100
        let premul_src = gdi_premultiply_bgra(gdi_pack_bgra(128, 200, 0, 0));
        assert_eq!(premul_src, gdi_pack_bgra(128, 100, 0, 0));

        let src = GdiSurface::new(2, 2, premul_src);
        let mut dst = GdiSurface::new(2, 2, gdi_pack_bgra(255, 0, 0, 200));

        let ftn = GdiBlendFunction {
            blend_op: AC_SRC_OVER,
            blend_flags: 0,
            source_constant_alpha: 255,
            alpha_format: AC_SRC_ALPHA,
        };
        assert!(gdi_alpha_blend(
            Some(&mut dc),
            &mut dst,
            0,
            0,
            2,
            2,
            &src,
            0,
            0,
            2,
            2,
            ftn
        ));
        // inv_a = 255 - 128 = 127; dst_b = round(200 * 127 / 255) = 100; dst_r = 100; dst_a = 128 + 127 = 255
        assert_eq!(dst.get(0, 0), gdi_pack_bgra(255, 100, 0, 100));

        // Combined AC_SRC_ALPHA + SourceConstantAlpha = 128 (effective alpha ~25%)
        let mut dst2 = GdiSurface::new(2, 2, gdi_pack_bgra(255, 0, 200, 0));
        let ftn_half = GdiBlendFunction {
            blend_op: AC_SRC_OVER,
            blend_flags: 0,
            source_constant_alpha: 128,
            alpha_format: AC_SRC_ALPHA,
        };
        assert!(gdi_alpha_blend(
            Some(&mut dc),
            &mut dst2,
            0,
            0,
            2,
            2,
            &src,
            0,
            0,
            2,
            2,
            ftn_half
        ));
        // sr_p = round(100*128/255)=50, sa_p = round(128*128/255)=64, inv_a = 191, dg = round(200*191/255)=150
        assert_eq!(dst2.get(0, 0), gdi_pack_bgra(255, 50, 150, 0));

        // Validation failures: bad BlendOp, non-zero BlendFlags, negative size, OOB src
        let bad_op = GdiBlendFunction {
            blend_op: 1,
            blend_flags: 0,
            source_constant_alpha: 255,
            alpha_format: 0,
        };
        assert!(!gdi_alpha_blend(None, &mut dst, 0, 0, 2, 2, &src, 0, 0, 2, 2, bad_op));
        assert!(!gdi_alpha_blend(None, &mut dst, 0, 0, -2, 2, &src, 0, 0, 2, 2, ftn));
        assert!(!gdi_alpha_blend(None, &mut dst, 0, 0, 2, 2, &src, 1, 0, 2, 2, ftn));
    }

    #[test]
    fn transparent_blt_skips_key_color() {
        let mut src = GdiSurface::new(2, 1, gdi_pack_bgra(255, 255, 0, 255)); // magenta key
        src.set(1, 0, gdi_pack_bgra(255, 10, 20, 30));
        let mut dst = GdiSurface::new(2, 1, gdi_pack_bgra(255, 99, 88, 77));

        let key = gdi_make_colorref(255, 0, 255);
        assert!(gdi_transparent_blt(
            None, &mut dst, 0, 0, 2, 1, &src, 0, 0, 2, 1, key
        ));
        assert_eq!(dst.get(0, 0), gdi_pack_bgra(255, 99, 88, 77)); // preserved
        assert_eq!(dst.get(1, 0), gdi_pack_bgra(255, 10, 20, 30)); // copied
    }

    #[test]
    fn cleartype_5tap_fir_impulse_and_color_balance() {
        // 1-subpixel impulse -> [28, 57, 85, 57, 28], sum = 255
        let impulse = [0u8, 0, 255, 0, 0];
        let mut out = [0u8; 5];
        gdi_cleartype_filter_row_5tap(&impulse, &mut out, None);
        assert_eq!(out, [28, 57, 85, 57, 28]);
        assert_eq!(out.iter().map(|&v| v as u32).sum::<u32>(), 255);

        // 3-subpixel-wide stem (1 full pixel) -> R, G, B channel energy sums are balanced
        let stem = [0u8, 0, 0, 255, 255, 255, 0, 0, 0];
        let mut filt = [0u8; 9];
        gdi_cleartype_filter_row_5tap(&stem, &mut filt, None);
        let sum_r = filt[0] as u32 + filt[3] as u32 + filt[6] as u32;
        let sum_g = filt[1] as u32 + filt[4] as u32 + filt[7] as u32;
        let sum_b = filt[2] as u32 + filt[5] as u32 + filt[8] as u32;
        assert_eq!(sum_r, 255);
        assert_eq!(sum_g, 254);
        assert_eq!(sum_b, 255);
    }

    #[test]
    fn cleartype_rgb_vs_bgr_and_gamma_lut() {
        // Linear gamma=1000 is exact identity
        let cfg_lin = ClearTypeConfig::new(FE_FONTSMOOTHINGORIENTATIONRGB, 1000, true);
        for i in 0..256usize {
            assert_eq!(cfg_lin.gamma_lut[i], i as u8);
            assert_eq!(cfg_lin.inv_gamma_lut[i], i as u8);
        }

        // XP default gamma=1400 is monotonic with exact endpoints
        let cfg_xp = ClearTypeConfig::new(FE_FONTSMOOTHINGORIENTATIONRGB, CLEARTYPE_CONTRAST_DEFAULT, true);
        assert_eq!(cfg_xp.gamma_lut[0], 0);
        assert_eq!(cfg_xp.gamma_lut[255], 255);
        for i in 1..256usize {
            assert!(cfg_xp.gamma_lut[i] >= cfg_xp.gamma_lut[i - 1]);
            assert!(cfg_xp.inv_gamma_lut[i] >= cfg_xp.inv_gamma_lut[i - 1]);
        }

        // RGB vs BGR glyph draw mirrors R and B subpixel channels on an asymmetric glyph
        let alpha_3x = [255u8, 0, 0, 0, 0, 0]; // 2px wide, only leftmost subpixel lit
        let glyph = ClearTypeGlyph3x {
            alpha_3x: &alpha_3x,
            width_px: 2,
            height_px: 1,
            subpixel_stride: 6,
        };
        let fg_black = gdi_make_colorref(0, 0, 0);

        let mut dc_rgb = GdiDcState::default();
        dc_rgb.cleartype = ClearTypeConfig::new(FE_FONTSMOOTHINGORIENTATIONRGB, 1400, false);
        let mut dst_rgb = GdiSurface::new(2, 1, 0xFFFF_FFFF);
        assert!(gdi_cleartype_draw_glyph_3x(
            Some(&mut dc_rgb),
            &mut dst_rgb,
            0,
            0,
            &glyph,
            fg_black
        ));

        let mut dc_bgr = GdiDcState::default();
        dc_bgr.cleartype = ClearTypeConfig::new(FE_FONTSMOOTHINGORIENTATIONBGR, 1400, false);
        let mut dst_bgr = GdiSurface::new(2, 1, 0xFFFF_FFFF);
        assert!(gdi_cleartype_draw_glyph_3x(
            Some(&mut dc_bgr),
            &mut dst_bgr,
            0,
            0,
            &glyph,
            fg_black
        ));

        let p_rgb = dst_rgb.get(0, 0);
        let p_bgr = dst_bgr.get(0, 0);
        assert_eq!(gdi_bgra_r(p_rgb), gdi_bgra_b(p_bgr));
        assert_eq!(gdi_bgra_b(p_rgb), gdi_bgra_r(p_bgr));
        assert_eq!(gdi_bgra_g(p_rgb), gdi_bgra_g(p_bgr));
        assert!(gdi_bgra_r(p_rgb) < gdi_bgra_b(p_rgb)); // leftmost subpixel darkened R in RGB mode
    }
}
