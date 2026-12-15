#![forbid(unsafe_code)]

//! Authentic Classic Start Menu 21px vertical left branding banner.
//!
//! PORT-REF: explorer.exe:startmnu.cpp:IMenuPopup_SetIconSize
//! PORT-REF: browseui.dll:menubar.cpp:CMenuDeskBar::SetBitmap
//! PORT-REF: browseui.dll:menubar.cpp:CMenuDeskBar::_OnSize

use alloc::vec;
use alloc::vec::Vec;

use super::Rgba;

/// Exact Windows 95/98/Me/NT4/2000 Classic Start Menu left banner width in pixels.
pub const SIDEBAR_WIDTH: u32 = 21;

/// Classic Start Menu outer 3D raised bevel thickness (left, top, right, bottom).
pub const CLASSIC_BEVEL_WIDTH: i32 = 3;

/// Default bottom margin before the first rotated glyph starts (bottom-to-top).
pub const BANNER_BOTTOM_PADDING: u32 = 8;

/// Classic Windows editions that display the 21px vertical left branding strip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClassicEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
}

const WIN95_SEGMENTS: &[BannerTextSegment] = &[
    BannerTextSegment::bold("Windows "),
    BannerTextSegment::regular("95"),
];
const WIN98_SEGMENTS: &[BannerTextSegment] = &[
    BannerTextSegment::bold("Windows "),
    BannerTextSegment::regular("98"),
];
const WINME_SEGMENTS: &[BannerTextSegment] = &[
    BannerTextSegment::bold("Windows "),
    BannerTextSegment::regular("Me"),
];
const WINNT4_SEGMENTS: &[BannerTextSegment] = &[
    BannerTextSegment::bold("Windows "),
    BannerTextSegment::regular("NT Workstation"),
];
const WIN2000_SEGMENTS: &[BannerTextSegment] = &[
    BannerTextSegment::bold("Windows 2000 "),
    BannerTextSegment::regular("Professional"),
];

impl ClassicEdition {
    /// All five Classic Start Menu editions in chronological release order.
    pub const ALL: [ClassicEdition; 5] = [
        ClassicEdition::Win95,
        ClassicEdition::Win98,
        ClassicEdition::WinMe,
        ClassicEdition::WinNt4,
        ClassicEdition::Win2000,
    ];

    /// Returns the branding specification for this edition.
    pub const fn banner_spec(self) -> ClassicBannerSpec {
        match self {
            ClassicEdition::Win95 => ClassicBannerSpec {
                edition: self,
                width: SIDEBAR_WIDTH,
                full_label: "Windows 95",
                segments: WIN95_SEGMENTS,
                top_color: Rgba::from_hex(0x808080),
                bottom_color: Rgba::from_hex(0x808080),
                text_color: Rgba::WHITE,
                bottom_padding_px: BANNER_BOTTOM_PADDING,
            },
            ClassicEdition::Win98 => ClassicBannerSpec {
                edition: self,
                width: SIDEBAR_WIDTH,
                full_label: "Windows 98",
                segments: WIN98_SEGMENTS,
                top_color: Rgba::from_hex(0x000080),
                bottom_color: Rgba::from_hex(0x1084D0),
                text_color: Rgba::WHITE,
                bottom_padding_px: BANNER_BOTTOM_PADDING,
            },
            ClassicEdition::WinMe => ClassicBannerSpec {
                edition: self,
                width: SIDEBAR_WIDTH,
                full_label: "Windows Me",
                segments: WINME_SEGMENTS,
                top_color: Rgba::from_hex(0x000080),
                bottom_color: Rgba::from_hex(0x1084D0),
                text_color: Rgba::WHITE,
                bottom_padding_px: BANNER_BOTTOM_PADDING,
            },
            ClassicEdition::WinNt4 => ClassicBannerSpec {
                edition: self,
                width: SIDEBAR_WIDTH,
                full_label: "Windows NT Workstation",
                segments: WINNT4_SEGMENTS,
                top_color: Rgba::from_hex(0x808080),
                bottom_color: Rgba::from_hex(0x808080),
                text_color: Rgba::WHITE,
                bottom_padding_px: BANNER_BOTTOM_PADDING,
            },
            ClassicEdition::Win2000 => ClassicBannerSpec {
                edition: self,
                width: SIDEBAR_WIDTH,
                full_label: "Windows 2000 Professional",
                segments: WIN2000_SEGMENTS,
                top_color: Rgba::from_hex(0x0A246A),
                bottom_color: Rgba::from_hex(0xA6CAF0),
                text_color: Rgba::WHITE,
                bottom_padding_px: BANNER_BOTTOM_PADDING,
            },
        }
    }
}

/// One styled text run inside the rotated branding banner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BannerTextSegment {
    pub text: &'static str,
    pub bold: bool,
}

impl BannerTextSegment {
    pub const fn bold(text: &'static str) -> Self {
        Self { text, bold: true }
    }

    pub const fn regular(text: &'static str) -> Self {
        Self { text, bold: false }
    }
}

/// Exact branding metrics and gradient specification for a Classic Start Menu banner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClassicBannerSpec {
    pub edition: ClassicEdition,
    pub width: u32,
    pub full_label: &'static str,
    pub segments: &'static [BannerTextSegment],
    pub top_color: Rgba,
    pub bottom_color: Rgba,
    pub text_color: Rgba,
    pub bottom_padding_px: u32,
}

impl ClassicBannerSpec {
    /// Returns true when the banner background is a vertical gradient rather than solid fill.
    pub const fn has_gradient(&self) -> bool {
        self.top_color.r != self.bottom_color.r
            || self.top_color.g != self.bottom_color.g
            || self.top_color.b != self.bottom_color.b
    }

    /// Samples the exact vertical background gradient color at row `y` within `height`.
    pub fn sample_background(&self, y: u32, height: u32) -> Rgba {
        if height <= 1 || !self.has_gradient() {
            return self.top_color;
        }
        let max_y = height - 1;
        let clamped_y = y.min(max_y);
        let lerp = |a: u8, b: u8| -> u8 {
            let num = a as u32 * (max_y - clamped_y) + b as u32 * clamped_y + (max_y / 2);
            (num / max_y) as u8
        };
        Rgba::rgb(
            lerp(self.top_color.r, self.bottom_color.r),
            lerp(self.top_color.g, self.bottom_color.g),
            lerp(self.top_color.b, self.bottom_color.b),
        )
    }
}

const GLYPH_HEIGHT: i32 = 9;

struct GlyphBitmap {
    width: i32,
    rows: [u8; 9],
}

/// 5x9 bitmap font for crisp 90-degree CCW vertical banner rendering.
/// Bit 4 (0x10) is column 0 (leftmost); bit 0 (0x01) is column 4 (rightmost).
fn lookup_glyph(ch: char) -> GlyphBitmap {
    match ch {
        ' ' => GlyphBitmap {
            width: 3,
            rows: [0; 9],
        },
        'W' => GlyphBitmap {
            width: 5,
            rows: [
                0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b10101, 0b11011, 0b10001, 0b00000,
            ],
        },
        'M' => GlyphBitmap {
            width: 5,
            rows: [
                0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001, 0b10001, 0b00000,
            ],
        },
        'N' => GlyphBitmap {
            width: 5,
            rows: [
                0b10001, 0b11001, 0b11001, 0b10101, 0b10011, 0b10011, 0b10001, 0b10001, 0b00000,
            ],
        },
        'T' => GlyphBitmap {
            width: 5,
            rows: [
                0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00000,
            ],
        },
        'P' => GlyphBitmap {
            width: 5,
            rows: [
                0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000, 0b10000, 0b00000,
            ],
        },
        'A' => GlyphBitmap {
            width: 5,
            rows: [
                0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001, 0b10001, 0b00000,
            ],
        },
        'S' => GlyphBitmap {
            width: 5,
            rows: [
                0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b10001, 0b01110, 0b00000,
            ],
        },
        'i' => GlyphBitmap {
            width: 3,
            rows: [
                0b01000, 0b00000, 0b11000, 0b01000, 0b01000, 0b01000, 0b01000, 0b11100, 0b00000,
            ],
        },
        'n' => GlyphBitmap {
            width: 5,
            rows: [
                0b00000, 0b00000, 0b10110, 0b11001, 0b10001, 0b10001, 0b10001, 0b10001, 0b00000,
            ],
        },
        'd' => GlyphBitmap {
            width: 5,
            rows: [
                0b00001, 0b00001, 0b01101, 0b10011, 0b10001, 0b10001, 0b10011, 0b01101, 0b00000,
            ],
        },
        'o' => GlyphBitmap {
            width: 5,
            rows: [
                0b00000, 0b00000, 0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110, 0b00000,
            ],
        },
        'w' => GlyphBitmap {
            width: 5,
            rows: [
                0b00000, 0b00000, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001, 0b00000,
            ],
        },
        's' => GlyphBitmap {
            width: 4,
            rows: [
                0b00000, 0b00000, 0b01110, 0b10000, 0b01100, 0b00010, 0b00010, 0b11100, 0b00000,
            ],
        },
        'e' => GlyphBitmap {
            width: 5,
            rows: [
                0b00000, 0b00000, 0b01110, 0b10001, 0b11111, 0b10000, 0b10001, 0b01110, 0b00000,
            ],
        },
        'r' => GlyphBitmap {
            width: 4,
            rows: [
                0b00000, 0b00000, 0b10110, 0b11000, 0b10000, 0b10000, 0b10000, 0b10000, 0b00000,
            ],
        },
        'k' => GlyphBitmap {
            width: 4,
            rows: [
                0b10000, 0b10000, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10010, 0b00000,
            ],
        },
        't' => GlyphBitmap {
            width: 4,
            rows: [
                0b01000, 0b01000, 0b11100, 0b01000, 0b01000, 0b01000, 0b01010, 0b00100, 0b00000,
            ],
        },
        'a' => GlyphBitmap {
            width: 5,
            rows: [
                0b00000, 0b00000, 0b01110, 0b00001, 0b01111, 0b10001, 0b10011, 0b01101, 0b00000,
            ],
        },
        'f' => GlyphBitmap {
            width: 4,
            rows: [
                0b00110, 0b01000, 0b11100, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b00000,
            ],
        },
        'l' => GlyphBitmap {
            width: 3,
            rows: [
                0b11000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b01000, 0b11100, 0b00000,
            ],
        },
        '0' => GlyphBitmap {
            width: 5,
            rows: [
                0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b10001, 0b01110, 0b00000,
            ],
        },
        '2' => GlyphBitmap {
            width: 5,
            rows: [
                0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111, 0b00000,
            ],
        },
        '5' => GlyphBitmap {
            width: 5,
            rows: [
                0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b00001, 0b10001, 0b01110, 0b00000,
            ],
        },
        '8' => GlyphBitmap {
            width: 5,
            rows: [
                0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b10001, 0b01110, 0b00000,
            ],
        },
        '9' => GlyphBitmap {
            width: 5,
            rows: [
                0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b10001, 0b01110, 0b00000,
            ],
        },
        _ => GlyphBitmap {
            width: 4,
            rows: [
                0b11110, 0b10010, 0b10010, 0b10010, 0b10010, 0b10010, 0b10010, 0b11110, 0b00000,
            ],
        },
    }
}

/// Computes the vertical pixel span required by the rotated banner label.
pub fn measure_banner_text_span_px(edition: ClassicEdition) -> u32 {
    let spec = edition.banner_spec();
    let mut span = 0i32;
    for seg in spec.segments {
        for ch in seg.text.chars() {
            let g = lookup_glyph(ch);
            let extra = if seg.bold && ch != ' ' { 1 } else { 0 };
            span += g.width + extra + 1;
        }
    }
    span.max(0) as u32
}

#[inline]
fn put_pixel_rgba32(
    buf: &mut [u8],
    stride_px: u32,
    buf_h: u32,
    x: i32,
    y: i32,
    color: Rgba,
) {
    if x < 0 || y < 0 || x >= stride_px as i32 || y >= buf_h as i32 {
        return;
    }
    let idx = ((y as usize) * (stride_px as usize) + (x as usize)) * 4;
    if idx + 4 > buf.len() {
        return;
    }
    buf[idx] = color.r;
    buf[idx + 1] = color.g;
    buf[idx + 2] = color.b;
    buf[idx + 3] = color.a;
}

/// Renders the exact 21px Classic Start Menu vertical branding banner into an RGBA8 framebuffer.
///
/// The background gradient fills `[dst_x .. dst_x + 21) x [dst_y .. dst_y + height)` and the
/// edition label is rasterized rotated 90 degrees CCW (reading bottom-to-top).
pub fn render_vertical_banner_rgba32(
    buf: &mut [u8],
    stride_px: u32,
    buf_h: u32,
    dst_x: i32,
    dst_y: i32,
    height: u32,
    edition: ClassicEdition,
) {
    if height == 0 || stride_px == 0 || buf_h == 0 {
        return;
    }
    let spec = edition.banner_spec();
    let w = spec.width as i32;
    let h = height as i32;

    for row in 0..height {
        let bg = spec.sample_background(row, height);
        let py = dst_y + row as i32;
        for col in 0..w {
            put_pixel_rgba32(buf, stride_px, buf_h, dst_x + col, py, bg);
        }
    }

    if crate::ported::text_render::has_host_text_renderer() {
        let scratch_w = height as usize;
        let scratch_h = spec.width as usize;
        let mut scratch = vec![0u8; scratch_w * scratch_h * 4];
        let mut cx = spec.bottom_padding_px as i32;
        let cy = 3i32;
        let color = [
            spec.text_color.r,
            spec.text_color.g,
            spec.text_color.b,
            spec.text_color.a,
        ];
        for seg in spec.segments {
            let style = crate::ported::text_render::TextStyle::new(14.0, seg.bold, false, false);
            crate::ported::text_render::draw_text_rgba32(
                &mut scratch,
                scratch_w,
                cx,
                cy,
                seg.text,
                color,
                style,
                scratch_w as i32,
            );
            cx += crate::ported::text_render::measure_text_px(seg.text, style);
        }
        // Rotate 90 degrees CCW onto the vertical banner strip with alpha blending.
        for sy in 0..scratch_h {
            let px = dst_x + sy as i32;
            if px < 0 || px >= stride_px as i32 {
                continue;
            }
            for sx in 0..scratch_w {
                let sidx = (sy * scratch_w + sx) * 4;
                let sa = scratch[sidx + 3];
                if sa == 0 {
                    continue;
                }
                let py = dst_y + h - 1 - sx as i32;
                if py < dst_y || py >= dst_y + h || py < 0 || py >= buf_h as i32 {
                    continue;
                }
                let didx = ((py as usize) * (stride_px as usize) + (px as usize)) * 4;
                if didx + 4 > buf.len() {
                    continue;
                }
                let a = sa as u32;
                let inv = 255 - a;
                buf[didx] = ((scratch[sidx] as u32 * a + buf[didx] as u32 * inv + 127) / 255) as u8;
                buf[didx + 1] =
                    ((scratch[sidx + 1] as u32 * a + buf[didx + 1] as u32 * inv + 127) / 255) as u8;
                buf[didx + 2] =
                    ((scratch[sidx + 2] as u32 * a + buf[didx + 2] as u32 * inv + 127) / 255) as u8;
                buf[didx + 3] = buf[didx + 3].max(sa);
            }
        }
        return;
    }

    // Fallback when no host TrueType font renderer is registered:
    // Center the 9px glyph ascent horizontally inside the 21px strip.
    let x_offset = (w - GLYPH_HEIGHT) / 2;
    let mut cursor_y = dst_y + h - 1 - (spec.bottom_padding_px as i32);

    for seg in spec.segments {
        for ch in seg.text.chars() {
            let glyph = lookup_glyph(ch);
            let bold_extra = if seg.bold && ch != ' ' { 1 } else { 0 };
            for (gy, &bits) in glyph.rows.iter().enumerate() {
                for gx in 0..glyph.width {
                    let mask = 1u8 << (4 - gx);
                    if (bits & mask) != 0 {
                        // 90-degree CCW rotation: glyph top (gy=0) sits on the left of the strip,
                        // glyph advance (gx increasing) progresses upward (decreasing Y).
                        let px = dst_x + x_offset + gy as i32;
                        let py = cursor_y - gx;
                        if py >= dst_y && py < dst_y + h {
                            put_pixel_rgba32(buf, stride_px, buf_h, px, py, spec.text_color);
                        }
                        if bold_extra > 0 {
                            let py_bold = cursor_y - (gx + 1);
                            if py_bold >= dst_y && py_bold < dst_y + h {
                                put_pixel_rgba32(
                                    buf,
                                    stride_px,
                                    buf_h,
                                    px,
                                    py_bold,
                                    spec.text_color,
                                );
                            }
                        }
                    }
                }
            }
            cursor_y -= glyph.width + bold_extra + 1;
        }
    }
}

/// Allocates and renders a standalone `21 x height` RGBA8 Classic Start Menu branding banner.
pub fn render_vertical_banner_to_vec(height: u32, edition: ClassicEdition) -> Vec<u8> {
    let mut buf = vec![0u8; (SIDEBAR_WIDTH as usize) * (height as usize) * 4];
    render_vertical_banner_rgba32(&mut buf, SIDEBAR_WIDTH, height, 0, 0, height, edition);
    buf
}
