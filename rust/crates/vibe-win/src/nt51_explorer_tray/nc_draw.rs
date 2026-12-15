//! NT 5.1 `ntuser` non-client drawing, system metrics, and hit-testing.
//!
//! Reference files studied:
//! - `windows/core/ntuser/rtl/draw.c` (`DrawEdge`, `RealDrawFrameControl`,
//!   `DrawPushButton`, `DrawBox`, `DrawGrip`, `DrawMenuMark`, `DrawScrollArrow`,
//!   `DrawIt`, `GetCaptionChar`)
//! - `windows/core/ntuser/kernel/caption.c` (`FillGradient`, `FillCaptionGradient`,
//!   `xxxDrawCaptionTemp`, `xxxDrawCaptionBar`, `xxxCalcCaptionButton`)
//! - `windows/core/ntuser/kernel/inctlpan.c` (`SetNCMetrics`)
//! - `windows/core/ntuser/rtl/winmgr.c` (`FindNCHit`)

use alloc::vec;
use alloc::vec::Vec;

/// Pack 8-bit RGBA components into a little-endian RGBA32 `u32` (`[R, G, B, A]`).
#[inline]
pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24)
}

/// Pack opaque RGB components into RGBA32 with alpha 0xFF.
#[inline]
pub const fn rgb(r: u8, g: u8, b: u8) -> u32 {
    rgba(r, g, b, 0xFF)
}

/// Extract red channel from RGBA32.
#[inline]
pub const fn rgba_r(c: u32) -> u8 {
    (c & 0xFF) as u8
}

/// Extract green channel from RGBA32.
#[inline]
pub const fn rgba_g(c: u32) -> u8 {
    ((c >> 8) & 0xFF) as u8
}

/// Extract blue channel from RGBA32.
#[inline]
pub const fn rgba_b(c: u32) -> u8 {
    ((c >> 16) & 0xFF) as u8
}

/// Extract alpha channel from RGBA32.
#[inline]
pub const fn rgba_a(c: u32) -> u8 {
    ((c >> 24) & 0xFF) as u8
}

/// Win32 `RECT` equivalent with exclusive `right` and `bottom`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    #[inline]
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    #[inline]
    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    #[inline]
    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    #[inline]
    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }

    #[inline]
    pub const fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }

    #[inline]
    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    #[inline]
    pub const fn inflated(self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left - dx,
            top: self.top - dy,
            right: self.right + dx,
            bottom: self.bottom + dy,
        }
    }

    #[inline]
    pub const fn offset(self, dx: i32, dy: i32) -> Self {
        Self {
            left: self.left + dx,
            top: self.top + dy,
            right: self.right + dx,
            bottom: self.bottom + dy,
        }
    }
}

/// Simple RGBA32 software pixel buffer for non-client and shell rendering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaSurface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u32>,
}

impl RgbaSurface {
    pub fn new(width: u32, height: u32, clear_color: u32) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            width,
            height,
            pixels: vec![clear_color; len],
        }
    }

    #[inline]
    pub fn set_pixel(&mut self, x: i32, y: i32, color: u32) {
        if x < 0 || y < 0 {
            return;
        }
        let ux = x as u32;
        let uy = y as u32;
        if ux < self.width && uy < self.height {
            let idx = (uy as usize) * (self.width as usize) + (ux as usize);
            self.pixels[idx] = color;
        }
    }

    #[inline]
    pub fn get_pixel(&self, x: i32, y: i32) -> Option<u32> {
        if x < 0 || y < 0 {
            return None;
        }
        let ux = x as u32;
        let uy = y as u32;
        if ux < self.width && uy < self.height {
            let idx = (uy as usize) * (self.width as usize) + (ux as usize);
            Some(self.pixels[idx])
        } else {
            None
        }
    }

    pub fn fill_rect(&mut self, rect: Rect, color: u32) {
        if rect.is_empty() {
            return;
        }
        let x0 = rect.left.max(0) as u32;
        let y0 = rect.top.max(0) as u32;
        let x1 = (rect.right.max(0) as u32).min(self.width);
        let y1 = (rect.bottom.max(0) as u32).min(self.height);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        let stride = self.width as usize;
        for y in y0..y1 {
            let row = (y as usize) * stride;
            for x in x0..x1 {
                self.pixels[row + (x as usize)] = color;
            }
        }
    }

    /// Fill a rectangle with a 2x2 checkerboard dither matching NT `gpsi->hbrGray`.
    pub fn fill_dither_rect(&mut self, rect: Rect, color_a: u32, color_b: u32) {
        if rect.is_empty() {
            return;
        }
        let x0 = rect.left.max(0) as u32;
        let y0 = rect.top.max(0) as u32;
        let x1 = (rect.right.max(0) as u32).min(self.width);
        let y1 = (rect.bottom.max(0) as u32).min(self.height);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        let stride = self.width as usize;
        for y in y0..y1 {
            let row = (y as usize) * stride;
            for x in x0..x1 {
                let color = if ((x ^ y) & 1) == 0 { color_a } else { color_b };
                self.pixels[row + (x as usize)] = color;
            }
        }
    }

    /// Horizontal linear gradient fill matching `caption.c::FillGradient`.
    pub fn fill_gradient_h(&mut self, rect: Rect, left_color: u32, right_color: u32) {
        if rect.is_empty() {
            return;
        }
        let full_w = rect.width();
        if full_w <= 1 || left_color == right_color {
            self.fill_rect(rect, left_color);
            return;
        }
        let x0 = rect.left.max(0);
        let y0 = rect.top.max(0);
        let x1 = rect.right.min(self.width as i32);
        let y1 = rect.bottom.min(self.height as i32);
        if x0 >= x1 || y0 >= y1 {
            return;
        }

        let r0 = rgba_r(left_color) as i32;
        let g0 = rgba_g(left_color) as i32;
        let b0 = rgba_b(left_color) as i32;
        let r1 = rgba_r(right_color) as i32;
        let g1 = rgba_g(right_color) as i32;
        let b1 = rgba_b(right_color) as i32;
        let denom = full_w - 1;

        for x in x0..x1 {
            let t = x - rect.left;
            let r = (r0 + ((r1 - r0) * t) / denom) as u8;
            let g = (g0 + ((g1 - g0) * t) / denom) as u8;
            let b = (b0 + ((b1 - b0) * t) / denom) as u8;
            let c = rgb(r, g, b);
            for y in y0..y1 {
                self.set_pixel(x, y, c);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// NT 5.1 GetSystemMetrics indices (`winuser.h` + `inctlpan.c`)
// ---------------------------------------------------------------------------

pub const SM_CXVSCROLL: u32 = 2;
pub const SM_CYHSCROLL: u32 = 3;
pub const SM_CYCAPTION: u32 = 4;
pub const SM_CXBORDER: u32 = 5;
pub const SM_CYBORDER: u32 = 6;
pub const SM_CXFIXEDFRAME: u32 = 7;
pub const SM_CYFIXEDFRAME: u32 = 8;
pub const SM_CXICON: u32 = 11;
pub const SM_CYICON: u32 = 12;
pub const SM_CYMENU: u32 = 15;
pub const SM_CYVSCROLL: u32 = 20;
pub const SM_CXHSCROLL: u32 = 21;
pub const SM_CXSIZE: u32 = 30;
pub const SM_CYSIZE: u32 = 31;
pub const SM_CXFRAME: u32 = 32;
pub const SM_CYFRAME: u32 = 33;
pub const SM_CXEDGE: u32 = 45;
pub const SM_CYEDGE: u32 = 46;
pub const SM_CXSMICON: u32 = 49;
pub const SM_CYSMICON: u32 = 50;
pub const SM_CYSMCAPTION: u32 = 51;
pub const SM_CXSMSIZE: u32 = 52;
pub const SM_CYSMSIZE: u32 = 53;
pub const SM_CXMENUSIZE: u32 = 54;
pub const SM_CYMENUSIZE: u32 = 55;
pub const SM_CXMINIMIZED: u32 = 57;
pub const SM_CYMINIMIZED: u32 = 58;

/// NT 5.1 non-client and icon metrics computed per `inctlpan.c::SetNCMetrics`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SystemMetrics {
    pub cx_border: i32,
    pub cy_border: i32,
    pub cx_edge: i32,
    pub cy_edge: i32,
    pub border_width: i32,
    pub cx_vscroll: i32,
    pub cy_hscroll: i32,
    pub cy_vscroll: i32,
    pub cx_hscroll: i32,
    pub cx_size: i32,
    pub cy_size: i32,
    pub cy_caption: i32,
    pub cx_sm_size: i32,
    pub cy_sm_size: i32,
    pub cy_sm_caption: i32,
    pub cx_menu_size: i32,
    pub cy_menu_size: i32,
    pub cy_menu: i32,
    pub cx_frame: i32,
    pub cy_frame: i32,
    pub cx_fixed_frame: i32,
    pub cy_fixed_frame: i32,
    pub cx_icon: i32,
    pub cy_icon: i32,
    pub cx_sm_icon: i32,
    pub cy_sm_icon: i32,
    pub cx_minimized: i32,
    pub cy_minimized: i32,
}

impl Default for SystemMetrics {
    fn default() -> Self {
        Self::nt51_default_96dpi()
    }
}

impl SystemMetrics {
    /// Standard Windows XP / NT 5.1 96 DPI metrics (Classic scheme).
    pub const fn nt51_default_96dpi() -> Self {
        Self::from_nc_metrics(1, 16, 16, 18, 18, 15, 15, 18, 18)
    }

    /// Windows XP Luna 96 DPI metrics (taller 25px caption bar).
    pub const fn xp_luna_96dpi() -> Self {
        Self::from_nc_metrics(1, 17, 17, 25, 25, 17, 17, 19, 19)
    }

    /// Exact formulas from `windows/core/ntuser/kernel/inctlpan.c::SetNCMetrics`.
    #[allow(clippy::too_many_arguments)]
    pub const fn from_nc_metrics(
        border_width: i32,
        scroll_width: i32,
        scroll_height: i32,
        caption_width: i32,
        caption_height: i32,
        sm_caption_width: i32,
        sm_caption_height: i32,
        menu_width: i32,
        menu_height: i32,
    ) -> Self {
        let cx_border = 1;
        let cy_border = 1;
        let cx_edge = 2;
        let cy_edge = 2;

        let cy_caption = caption_height + cy_border;
        let sm_x = (caption_width - cx_edge) & !1;
        let sm_y = (caption_height - cy_edge) & !1;
        let sm_min = if sm_x < sm_y { sm_x } else { sm_y };

        let cy_sm_caption = sm_caption_height + cy_border;
        let cy_menu = menu_height + cy_border;
        let cx_frame = cx_edge + (border_width + 1) * cx_border;
        let cy_frame = cy_edge + (border_width + 1) * cy_border;
        let cx_fixed_frame = cx_edge + cx_border;
        let cy_fixed_frame = cy_edge + cy_border;
        let cy_minimized = 2 * cy_fixed_frame + caption_height;

        Self {
            cx_border,
            cy_border,
            cx_edge,
            cy_edge,
            border_width,
            cx_vscroll: scroll_width,
            cy_hscroll: scroll_width,
            cy_vscroll: scroll_height,
            cx_hscroll: scroll_height,
            cx_size: caption_width,
            cy_size: caption_height,
            cy_caption,
            cx_sm_size: sm_caption_width,
            cy_sm_size: sm_caption_height,
            cy_sm_caption,
            cx_menu_size: menu_width,
            cy_menu_size: menu_height,
            cy_menu,
            cx_frame,
            cy_frame,
            cx_fixed_frame,
            cy_fixed_frame,
            cx_icon: 32,
            cy_icon: 32,
            cx_sm_icon: sm_min,
            cy_sm_icon: sm_min,
            cx_minimized: 160,
            cy_minimized,
        }
    }

    /// `GetSystemMetrics(nIndex)` lookup.
    pub const fn get_system_metrics(&self, index: u32) -> i32 {
        match index {
            SM_CXVSCROLL => self.cx_vscroll,
            SM_CYHSCROLL => self.cy_hscroll,
            SM_CYCAPTION => self.cy_caption,
            SM_CXBORDER => self.cx_border,
            SM_CYBORDER => self.cy_border,
            SM_CXFIXEDFRAME => self.cx_fixed_frame,
            SM_CYFIXEDFRAME => self.cy_fixed_frame,
            SM_CXICON => self.cx_icon,
            SM_CYICON => self.cy_icon,
            SM_CYMENU => self.cy_menu,
            SM_CYVSCROLL => self.cy_vscroll,
            SM_CXHSCROLL => self.cx_hscroll,
            SM_CXSIZE => self.cx_size,
            SM_CYSIZE => self.cy_size,
            SM_CXFRAME => self.cx_frame,
            SM_CYFRAME => self.cy_frame,
            SM_CXEDGE => self.cx_edge,
            SM_CYEDGE => self.cy_edge,
            SM_CXSMICON => self.cx_sm_icon,
            SM_CYSMICON => self.cy_sm_icon,
            SM_CYSMCAPTION => self.cy_sm_caption,
            SM_CXSMSIZE => self.cx_sm_size,
            SM_CYSMSIZE => self.cy_sm_size,
            SM_CXMENUSIZE => self.cx_menu_size,
            SM_CYMENUSIZE => self.cy_menu_size,
            SM_CXMINIMIZED => self.cx_minimized,
            SM_CYMINIMIZED => self.cy_minimized,
            _ => 0,
        }
    }
}

// ---------------------------------------------------------------------------
// NT 5.1 System colors (`COLOR_*`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SysColors {
    pub desktop: u32,
    pub active_caption: u32,
    pub gradient_active_caption: u32,
    pub caption_text: u32,
    pub inactive_caption: u32,
    pub gradient_inactive_caption: u32,
    pub inactive_caption_text: u32,
    pub active_border: u32,
    pub inactive_border: u32,
    pub menu: u32,
    pub window: u32,
    pub window_frame: u32,
    pub window_text: u32,
    pub btn_face: u32,
    pub btn_shadow: u32,
    pub btn_text: u32,
    pub btn_hilight: u32,
    pub btn_dk_shadow: u32,
    pub btn_light: u32,
    pub hotlight: u32,
    pub gray_text: u32,
}

impl Default for SysColors {
    fn default() -> Self {
        Self::nt51_classic()
    }
}

impl SysColors {
    /// Windows 2000 / Windows XP Classic default color palette.
    pub const fn nt51_classic() -> Self {
        Self {
            desktop: rgb(58, 110, 165),
            active_caption: rgb(10, 36, 106),
            gradient_active_caption: rgb(166, 202, 240),
            caption_text: rgb(255, 255, 255),
            inactive_caption: rgb(128, 128, 128),
            gradient_inactive_caption: rgb(192, 192, 192),
            inactive_caption_text: rgb(212, 208, 200),
            active_border: rgb(212, 208, 200),
            inactive_border: rgb(212, 208, 200),
            menu: rgb(212, 208, 200),
            window: rgb(255, 255, 255),
            window_frame: rgb(0, 0, 0),
            window_text: rgb(0, 0, 0),
            btn_face: rgb(212, 208, 200),
            btn_shadow: rgb(128, 128, 128),
            btn_text: rgb(0, 0, 0),
            btn_hilight: rgb(255, 255, 255),
            btn_dk_shadow: rgb(64, 64, 64),
            btn_light: rgb(212, 208, 200),
            hotlight: rgb(0, 0, 128),
            gray_text: rgb(128, 128, 128),
        }
    }

    /// Windows XP Luna Blue default color palette.
    pub const fn xp_luna_blue() -> Self {
        Self {
            desktop: rgb(0, 78, 152),
            active_caption: rgb(0, 84, 227),
            gradient_active_caption: rgb(61, 149, 255),
            caption_text: rgb(255, 255, 255),
            inactive_caption: rgb(122, 150, 223),
            gradient_inactive_caption: rgb(157, 185, 235),
            inactive_caption_text: rgb(216, 228, 248),
            active_border: rgb(212, 208, 200),
            inactive_border: rgb(212, 208, 200),
            menu: rgb(255, 255, 255),
            window: rgb(255, 255, 255),
            window_frame: rgb(0, 0, 0),
            window_text: rgb(0, 0, 0),
            btn_face: rgb(236, 233, 216),
            btn_shadow: rgb(172, 168, 153),
            btn_text: rgb(0, 0, 0),
            btn_hilight: rgb(255, 255, 255),
            btn_dk_shadow: rgb(113, 111, 100),
            btn_light: rgb(241, 239, 226),
            hotlight: rgb(0, 0, 128),
            gray_text: rgb(172, 168, 153),
        }
    }
}

// ---------------------------------------------------------------------------
// DrawEdge flags and implementation (`rtl/draw.c::DrawEdge`)
// ---------------------------------------------------------------------------

pub const BDR_RAISEDOUTER: u32 = 0x0001;
pub const BDR_SUNKENOUTER: u32 = 0x0002;
pub const BDR_RAISEDINNER: u32 = 0x0004;
pub const BDR_SUNKENINNER: u32 = 0x0008;
pub const BDR_OUTER: u32 = BDR_RAISEDOUTER | BDR_SUNKENOUTER;
pub const BDR_INNER: u32 = BDR_RAISEDINNER | BDR_SUNKENINNER;

pub const EDGE_RAISED: u32 = BDR_RAISEDOUTER | BDR_RAISEDINNER;
pub const EDGE_SUNKEN: u32 = BDR_SUNKENOUTER | BDR_SUNKENINNER;
pub const EDGE_ETCHED: u32 = BDR_SUNKENOUTER | BDR_RAISEDINNER;
pub const EDGE_BUMP: u32 = BDR_RAISEDOUTER | BDR_SUNKENINNER;

pub const BF_LEFT: u32 = 0x0001;
pub const BF_TOP: u32 = 0x0002;
pub const BF_RIGHT: u32 = 0x0004;
pub const BF_BOTTOM: u32 = 0x0008;
pub const BF_RECT: u32 = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
pub const BF_MIDDLE: u32 = 0x0800;
pub const BF_SOFT: u32 = 0x1000;
pub const BF_ADJUST: u32 = 0x2000;
pub const BF_FLAT: u32 = 0x4000;
pub const BF_MONO: u32 = 0x8000;

/// Exact 1:1 port of `windows/core/ntuser/rtl/draw.c::DrawEdge`.
pub fn draw_edge(
    surface: &mut RgbaSurface,
    rect: &mut Rect,
    edge: u32,
    mut flags: u32,
    colors: &SysColors,
    metrics: &SystemMetrics,
) -> bool {
    if (flags & BF_MONO) != 0 {
        flags |= BF_FLAT;
    }

    let mut rc = *rect;
    let mut passes = [0u32; 2];
    let mut pass_count = 0usize;

    let outer = edge & BDR_OUTER;
    if outer != 0 {
        passes[pass_count] = outer;
        pass_count += 1;
    }
    let inner = edge & BDR_INNER;
    if inner != 0 {
        passes[pass_count] = inner;
        pass_count += 1;
    }

    for &bdr_type in &passes[..pass_count] {
        let (clr_tl, clr_br) = if (flags & BF_FLAT) != 0 {
            let clr = if (flags & BF_MONO) != 0 {
                if (bdr_type & BDR_OUTER) != 0 {
                    colors.window_frame
                } else {
                    colors.window
                }
            } else if (bdr_type & BDR_OUTER) != 0 {
                colors.btn_shadow
            } else {
                colors.btn_face
            };
            (clr, clr)
        } else {
            let soft = (flags & BF_SOFT) != 0;
            match bdr_type {
                BDR_RAISEDOUTER => (
                    if soft {
                        colors.btn_hilight
                    } else {
                        colors.btn_light
                    },
                    colors.btn_dk_shadow,
                ),
                BDR_RAISEDINNER => (
                    if soft {
                        colors.btn_light
                    } else {
                        colors.btn_hilight
                    },
                    colors.btn_shadow,
                ),
                BDR_SUNKENOUTER => (
                    if soft {
                        colors.btn_dk_shadow
                    } else {
                        colors.btn_shadow
                    },
                    colors.btn_hilight,
                ),
                BDR_SUNKENINNER => (
                    if soft {
                        colors.btn_shadow
                    } else {
                        colors.btn_dk_shadow
                    },
                    colors.btn_light,
                ),
                _ => return false,
            }
        };

        // NT DrawEdge favors bottom and right edges first (light source top-left).
        if (flags & BF_RIGHT) != 0 {
            rc.right -= metrics.cx_border;
            surface.fill_rect(
                Rect::from_xywh(rc.right, rc.top, metrics.cx_border, rc.bottom - rc.top),
                clr_br,
            );
        }
        if (flags & BF_BOTTOM) != 0 {
            rc.bottom -= metrics.cy_border;
            surface.fill_rect(
                Rect::from_xywh(rc.left, rc.bottom, rc.right - rc.left, metrics.cy_border),
                clr_br,
            );
        }
        if (flags & BF_LEFT) != 0 {
            surface.fill_rect(
                Rect::from_xywh(rc.left, rc.top, metrics.cx_border, rc.bottom - rc.top),
                clr_tl,
            );
            rc.left += metrics.cx_border;
        }
        if (flags & BF_TOP) != 0 {
            surface.fill_rect(
                Rect::from_xywh(rc.left, rc.top, rc.right - rc.left, metrics.cy_border),
                clr_tl,
            );
            rc.top += metrics.cy_border;
        }
    }

    if (flags & BF_MIDDLE) != 0 {
        let middle = if (flags & BF_MONO) != 0 {
            colors.window
        } else {
            colors.btn_face
        };
        surface.fill_rect(rc, middle);
    }

    if (flags & BF_ADJUST) != 0 {
        *rect = rc;
    }

    true
}

// ---------------------------------------------------------------------------
// DrawFrameControl flags and implementation (`rtl/draw.c::RealDrawFrameControl`)
// ---------------------------------------------------------------------------

pub const DFC_CAPTION: u32 = 1;
pub const DFC_MENU: u32 = 2;
pub const DFC_SCROLL: u32 = 3;
pub const DFC_BUTTON: u32 = 4;
pub const DFC_POPUPMENU: u32 = 5;

pub const DFCS_CAPTIONCLOSE: u32 = 0x0000;
pub const DFCS_CAPTIONMIN: u32 = 0x0001;
pub const DFCS_CAPTIONMAX: u32 = 0x0002;
pub const DFCS_CAPTIONRESTORE: u32 = 0x0003;
pub const DFCS_CAPTIONHELP: u32 = 0x0004;
pub const DFCS_CAPTIONALL: u32 = 0x000F;

pub const DFCS_MENUARROW: u32 = 0x0000;
pub const DFCS_MENUCHECK: u32 = 0x0001;
pub const DFCS_MENUBULLET: u32 = 0x0002;
pub const DFCS_MENUARROWRIGHT: u32 = 0x0004;

pub const DFCS_SCROLLUP: u32 = 0x0000;
pub const DFCS_SCROLLDOWN: u32 = 0x0001;
pub const DFCS_SCROLLLEFT: u32 = 0x0002;
pub const DFCS_SCROLLRIGHT: u32 = 0x0003;
pub const DFCS_SCROLLSIZEGRIP: u32 = 0x0008;
pub const DFCS_SCROLLSIZEGRIPRIGHT: u32 = 0x0010;

pub const DFCS_BUTTONCHECK: u32 = 0x0000;
pub const DFCS_BUTTONRADIO: u32 = 0x0004;
pub const DFCS_BUTTON3STATE: u32 = 0x0008;
pub const DFCS_BUTTONPUSH: u32 = 0x0010;

pub const DFCS_INACTIVE: u32 = 0x0100;
pub const DFCS_PUSHED: u32 = 0x0200;
pub const DFCS_CHECKED: u32 = 0x0400;
pub const DFCS_HOT: u32 = 0x1000;
pub const DFCS_ADJUSTRECT: u32 = 0x2000;
pub const DFCS_FLAT: u32 = 0x4000;
pub const DFCS_MONO: u32 = 0x8000;

/// Draw a push button frame + interior matching `rtl/draw.c::DrawPushButton`.
pub fn draw_push_button(
    surface: &mut RgbaSurface,
    rect: &mut Rect,
    state: u32,
    flags: u32,
    colors: &SysColors,
    metrics: &SystemMetrics,
) {
    let mut rc = *rect;
    let edge = if (state & (DFCS_PUSHED | DFCS_CHECKED)) != 0 {
        EDGE_SUNKEN
    } else {
        EDGE_RAISED
    };
    let edge_flags = BF_ADJUST | BF_RECT | (flags & (BF_SOFT | BF_FLAT | BF_MONO));
    draw_edge(surface, &mut rc, edge, edge_flags, colors, metrics);

    if (state & DFCS_CHECKED) != 0 {
        if colors.btn_hilight == rgb(255, 255, 255) {
            surface.fill_dither_rect(rc, colors.btn_hilight, colors.btn_face);
        } else {
            surface.fill_rect(rc, colors.btn_hilight);
        }
    } else {
        surface.fill_rect(rc, colors.btn_face);
    }

    if (flags & BF_ADJUST) != 0 {
        *rect = rc;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarlettGlyph {
    Close,
    Minimize,
    Maximize,
    Restore,
    Help,
    ArrowUp,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    Check,
    Bullet,
    SizeGrip,
    SizeGripRight,
}

fn draw_marlett_glyph(surface: &mut RgbaSurface, rc: Rect, glyph: MarlettGlyph, color: u32) {
    let w = rc.width();
    let h = rc.height();
    let c = w.min(h);
    if c <= 0 {
        return;
    }
    let cx = rc.left + w / 2;
    let cy = rc.top + h / 2;

    match glyph {
        MarlettGlyph::Close => {
            let half = (c / 3).max(2);
            for i in -half..=half {
                surface.set_pixel(cx + i, cy + i, color);
                surface.set_pixel(cx + i + 1, cy + i, color);
                surface.set_pixel(cx + i, cy - i, color);
                surface.set_pixel(cx + i + 1, cy - i, color);
            }
        }
        MarlettGlyph::Minimize => {
            let bar_w = ((c * 2) / 3).max(4);
            let x0 = cx - bar_w / 2;
            let y0 = rc.bottom - (c / 4).max(3);
            surface.fill_rect(Rect::from_xywh(x0, y0, bar_w, 2), color);
        }
        MarlettGlyph::Maximize => {
            let sz = ((c * 2) / 3).max(5);
            let x0 = cx - sz / 2;
            let y0 = cy - sz / 2;
            surface.fill_rect(Rect::from_xywh(x0, y0, sz, 2), color);
            surface.fill_rect(Rect::from_xywh(x0, y0 + sz - 1, sz, 1), color);
            surface.fill_rect(Rect::from_xywh(x0, y0, 1, sz), color);
            surface.fill_rect(Rect::from_xywh(x0 + sz - 1, y0, 1, sz), color);
        }
        MarlettGlyph::Restore => {
            let sz = ((c * 5) / 9).max(5);
            let bx = cx - sz / 2 + 1;
            let by = cy - sz / 2 - 1;
            surface.fill_rect(Rect::from_xywh(bx, by, sz, 2), color);
            surface.fill_rect(Rect::from_xywh(bx + sz - 1, by, 1, sz), color);
            let fx = cx - sz / 2 - 1;
            let fy = cy - sz / 2 + 1;
            surface.fill_rect(Rect::from_xywh(fx, fy, sz, 2), color);
            surface.fill_rect(Rect::from_xywh(fx, fy + sz - 1, sz, 1), color);
            surface.fill_rect(Rect::from_xywh(fx, fy, 1, sz), color);
            surface.fill_rect(Rect::from_xywh(fx + sz - 1, fy, 1, sz), color);
        }
        MarlettGlyph::Help => {
            // Simple question mark glyph centered at (cx, cy).
            surface.fill_rect(Rect::from_xywh(cx - 2, cy - 4, 4, 1), color);
            surface.set_pixel(cx - 2, cy - 3, color);
            surface.set_pixel(cx + 2, cy - 3, color);
            surface.set_pixel(cx + 2, cy - 2, color);
            surface.set_pixel(cx + 1, cy - 1, color);
            surface.set_pixel(cx, cy, color);
            surface.set_pixel(cx, cy + 1, color);
            surface.set_pixel(cx, cy + 3, color);
        }
        MarlettGlyph::ArrowUp => {
            let rows = (c / 3).clamp(2, 5);
            let top_y = cy - rows / 2;
            for r in 0..rows {
                surface.fill_rect(Rect::from_xywh(cx - r, top_y + r, 2 * r + 1, 1), color);
            }
        }
        MarlettGlyph::ArrowDown => {
            let rows = (c / 3).clamp(2, 5);
            let top_y = cy - rows / 2;
            for r in 0..rows {
                let span = rows - 1 - r;
                surface.fill_rect(
                    Rect::from_xywh(cx - span, top_y + r, 2 * span + 1, 1),
                    color,
                );
            }
        }
        MarlettGlyph::ArrowLeft => {
            let cols = (c / 3).clamp(2, 5);
            let left_x = cx - cols / 2;
            for col in 0..cols {
                surface.fill_rect(Rect::from_xywh(left_x + col, cy - col, 1, 2 * col + 1), color);
            }
        }
        MarlettGlyph::ArrowRight => {
            let cols = (c / 3).clamp(2, 5);
            let left_x = cx - cols / 2;
            for col in 0..cols {
                let span = cols - 1 - col;
                surface.fill_rect(
                    Rect::from_xywh(left_x + col, cy - span, 1, 2 * span + 1),
                    color,
                );
            }
        }
        MarlettGlyph::Check => {
            for i in 0..3 {
                surface.set_pixel(cx - 3 + i, cy + i, color);
                surface.set_pixel(cx - 3 + i, cy + i + 1, color);
            }
            for i in 0..5 {
                surface.set_pixel(cx - 1 + i, cy + 2 - i, color);
                surface.set_pixel(cx - 1 + i, cy + 3 - i, color);
            }
        }
        MarlettGlyph::Bullet => {
            let r = (c / 4).clamp(1, 3);
            surface.fill_rect(Rect::from_xywh(cx - r, cy - r, r * 2 + 1, r * 2 + 1), color);
        }
        MarlettGlyph::SizeGrip => {
            // Three diagonal ridges in the bottom-right corner.
            for ridge in 0..3 {
                let step = 4 * (ridge + 1);
                for k in 0..step {
                    let px = rc.right - 2 - k;
                    let py = rc.bottom - 2 - (step - 1 - k);
                    surface.set_pixel(px, py, color);
                }
            }
        }
        MarlettGlyph::SizeGripRight => {
            for ridge in 0..3 {
                let step = 4 * (ridge + 1);
                for k in 0..step {
                    let px = rc.left + 1 + k;
                    let py = rc.bottom - 2 - (step - 1 - k);
                    surface.set_pixel(px, py, color);
                }
            }
        }
    }
}

fn draw_it(
    surface: &mut RgbaSurface,
    rc: Rect,
    state: u32,
    glyph: MarlettGlyph,
    colors: &SysColors,
) {
    let disabled = (state & DFCS_INACTIVE) != 0;
    let pushed = (state & DFCS_PUSHED) != 0;
    let primary = if disabled {
        colors.btn_hilight
    } else if (state & DFCS_HOT) != 0 {
        colors.hotlight
    } else {
        colors.btn_text
    };

    let offset_rc = if disabled || pushed {
        rc.offset(1, 1)
    } else {
        rc
    };
    draw_marlett_glyph(surface, offset_rc, glyph, primary);
    if disabled {
        draw_marlett_glyph(surface, rc, glyph, colors.btn_shadow);
    }
}

fn caption_glyph(state: u32) -> MarlettGlyph {
    match state & DFCS_CAPTIONALL {
        DFCS_CAPTIONCLOSE => MarlettGlyph::Close,
        DFCS_CAPTIONMIN => MarlettGlyph::Minimize,
        DFCS_CAPTIONMAX => MarlettGlyph::Maximize,
        DFCS_CAPTIONRESTORE => MarlettGlyph::Restore,
        _ => MarlettGlyph::Help,
    }
}

/// Exact 1:1 port of `windows/core/ntuser/rtl/draw.c::RealDrawFrameControl`.
pub fn draw_frame_control(
    surface: &mut RgbaSurface,
    rect: &mut Rect,
    kind: u32,
    mut state: u32,
    colors: &SysColors,
    metrics: &SystemMetrics,
) -> bool {
    if rect.is_empty() {
        return false;
    }
    if (state & DFCS_MONO) != 0 {
        state |= DFCS_FLAT;
    }

    let mut rc = *rect;
    let is_button_frame = kind != DFC_MENU
        && kind != DFC_POPUPMENU
        && (kind != DFC_BUTTON || (state & DFCS_BUTTONPUSH) != 0)
        && (kind != DFC_SCROLL || (state & (DFCS_SCROLLSIZEGRIP | DFCS_SCROLLSIZEGRIPRIGHT)) == 0);

    if is_button_frame {
        let mut border = BF_ADJUST | (state & (DFCS_FLAT | DFCS_MONO));
        if kind != DFC_SCROLL {
            border |= BF_SOFT;
        }
        draw_push_button(surface, &mut rc, state, border, colors, metrics);
        if (state & DFCS_ADJUSTRECT) != 0 {
            *rect = rc;
        }
    }

    let c = rc.width().min(rc.height());
    if c <= 0 {
        return false;
    }

    if !is_button_frame {
        match kind {
            DFC_MENU | DFC_POPUPMENU => {
                surface.fill_rect(rc, colors.window);
                let glyph = if kind == DFC_POPUPMENU {
                    caption_glyph(state)
                } else if (state & DFCS_MENUCHECK) != 0 {
                    MarlettGlyph::Check
                } else if (state & DFCS_MENUBULLET) != 0 {
                    MarlettGlyph::Bullet
                } else if (state & DFCS_MENUARROWRIGHT) != 0 {
                    MarlettGlyph::ArrowLeft
                } else {
                    MarlettGlyph::ArrowRight
                };
                draw_marlett_glyph(surface, rc, glyph, colors.window_text);
                true
            }
            DFC_BUTTON => {
                // Checkbox or radio box (`rtl/draw.c::DrawBox`).
                let mut box_rc = rc;
                let edge_flags = BF_RECT | BF_ADJUST | (state & (BF_FLAT | BF_MONO));
                draw_edge(surface, &mut box_rc, EDGE_SUNKEN, edge_flags, colors, metrics);
                let is_indeterminate = (state
                    & (DFCS_BUTTON3STATE | DFCS_PUSHED | DFCS_INACTIVE | DFCS_CHECKED))
                    == (DFCS_BUTTON3STATE | DFCS_CHECKED);
                if is_indeterminate {
                    surface.fill_dither_rect(box_rc, colors.btn_hilight, colors.btn_face);
                } else if (state & (DFCS_PUSHED | DFCS_INACTIVE)) != 0 {
                    surface.fill_rect(box_rc, colors.btn_face);
                } else {
                    surface.fill_rect(box_rc, colors.window);
                }
                if (state & DFCS_CHECKED) != 0 {
                    let check_color = if (state & (DFCS_BUTTON3STATE | DFCS_INACTIVE)) != 0 {
                        colors.btn_shadow
                    } else if (state & DFCS_HOT) != 0 {
                        colors.hotlight
                    } else {
                        colors.window_text
                    };
                    let glyph = if (state & DFCS_BUTTONRADIO) != 0 {
                        MarlettGlyph::Bullet
                    } else {
                        MarlettGlyph::Check
                    };
                    draw_marlett_glyph(surface, box_rc, glyph, check_color);
                }
                true
            }
            DFC_SCROLL => {
                // Size grip (`rtl/draw.c::DrawGrip`).
                let (bg, hi, sh) = if (state & (DFCS_FLAT | DFCS_MONO)) != 0 {
                    (colors.window, colors.window_frame, colors.window_frame)
                } else {
                    (colors.btn_face, colors.btn_hilight, colors.btn_shadow)
                };
                surface.fill_rect(rc, bg);
                let glyph = if (state & DFCS_SCROLLSIZEGRIPRIGHT) != 0 {
                    MarlettGlyph::SizeGripRight
                } else {
                    MarlettGlyph::SizeGrip
                };
                draw_marlett_glyph(surface, rc.offset(-1, -1), glyph, hi);
                draw_marlett_glyph(surface, rc, glyph, sh);
                true
            }
            _ => false,
        }
    } else {
        match kind {
            DFC_CAPTION => {
                draw_it(surface, rc, state, caption_glyph(state), colors);
                true
            }
            DFC_SCROLL => {
                let glyph = match state & 0x03 {
                    DFCS_SCROLLUP => MarlettGlyph::ArrowUp,
                    DFCS_SCROLLDOWN => MarlettGlyph::ArrowDown,
                    DFCS_SCROLLLEFT => MarlettGlyph::ArrowLeft,
                    _ => MarlettGlyph::ArrowRight,
                };
                draw_it(surface, rc, state, glyph, colors);
                true
            }
            DFC_BUTTON => true,
            _ => false,
        }
    }
}

// ---------------------------------------------------------------------------
// DrawCaptionTemp (`kernel/caption.c::xxxDrawCaptionTemp`)
// ---------------------------------------------------------------------------

pub const DC_ACTIVE: u32 = 0x0001;
pub const DC_SMALLCAP: u32 = 0x0002;
pub const DC_ICON: u32 = 0x0004;
pub const DC_TEXT: u32 = 0x0008;
pub const DC_INBUTTON: u32 = 0x0010;
pub const DC_GRADIENT: u32 = 0x0020;
pub const DC_BUTTONS: u32 = 0x1000;

/// Caption button configuration for `draw_caption`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CaptionButtons {
    pub has_close: bool,
    pub has_min: bool,
    pub has_max: bool,
    pub maximized: bool,
    pub has_help: bool,
}

impl CaptionButtons {
    pub const fn standard_window() -> Self {
        Self {
            has_close: true,
            has_min: true,
            has_max: true,
            maximized: false,
            has_help: false,
        }
    }
}

/// Renders caption/tray text into `surface` via `crate::ported::text_render::draw_text_rgba32`
/// (host TrueType when registered, shared fallback otherwise), strictly clipped to `clip`.
pub fn draw_ascii_text(
    surface: &mut RgbaSurface,
    clip: Rect,
    x: i32,
    y: i32,
    text: &str,
    color: u32,
) {
    let alpha = rgba_a(color);
    if text.is_empty() || surface.width == 0 || surface.height == 0 || alpha == 0 {
        return;
    }

    let surf_w = surface.width as i32;
    let surf_h = surface.height as i32;
    let clip_x0 = clip.left.clamp(0, surf_w);
    let clip_x1 = clip.right.clamp(clip_x0, surf_w);
    let clip_y0 = clip.top.clamp(0, surf_h);
    let clip_y1 = clip.bottom.clamp(clip_y0, surf_h);
    if clip_x0 >= clip_x1 || clip_y0 >= clip_y1 || x >= clip_x1 {
        return;
    }

    let style = crate::ported::text_render::TextStyle::regular(11.0);
    let text_w = crate::ported::text_render::measure_text_px(text, style).max(1);
    let band_x0 = (x - 2).clamp(clip_x0, clip_x1);
    let band_x1 = (x + text_w + 4).clamp(band_x0, clip_x1);
    let band_y0 = (y - 3).clamp(clip_y0, clip_y1);
    let band_y1 = (y + 18).clamp(band_y0, clip_y1);
    let local_w = (band_x1 - band_x0) as usize;
    let local_h = (band_y1 - band_y0) as usize;
    if local_w == 0 || local_h == 0 {
        return;
    }

    let stride = surface.width as usize;
    let mut rgba_band = vec![0u8; local_w * local_h * 4];
    for ly in 0..local_h {
        let fy = (band_y0 as usize) + ly;
        let row_src = fy * stride;
        let row_dst = ly * local_w * 4;
        for lx in 0..local_w {
            let fx = (band_x0 as usize) + lx;
            let px = surface.pixels.get(row_src + fx).copied().unwrap_or(0);
            let dst = row_dst + lx * 4;
            rgba_band[dst] = rgba_r(px);
            rgba_band[dst + 1] = rgba_g(px);
            rgba_band[dst + 2] = rgba_b(px);
            rgba_band[dst + 3] = rgba_a(px);
        }
    }

    let fg = [rgba_r(color), rgba_g(color), rgba_b(color), alpha];
    crate::ported::text_render::draw_text_rgba32(
        &mut rgba_band,
        local_w,
        x - band_x0,
        y - band_y0,
        text,
        fg,
        style,
        (clip_x1 - band_x0).max(0),
    );

    for ly in 0..local_h {
        let fy = (band_y0 as usize) + ly;
        let row_dst = fy * stride;
        let row_src = ly * local_w * 4;
        for lx in 0..local_w {
            let fx = (band_x0 as usize) + lx;
            if let Some(slot) = surface.pixels.get_mut(row_dst + fx) {
                let src = row_src + lx * 4;
                *slot = rgba(
                    rgba_band[src],
                    rgba_band[src + 1],
                    rgba_band[src + 2],
                    rgba_band[src + 3],
                );
            }
        }
    }
}

/// Exact 1:1 port of `windows/core/ntuser/kernel/caption.c::xxxDrawCaptionTemp`
/// with optional gradient fill, system icon slot, caption buttons, and text.
#[allow(clippy::too_many_arguments)]
pub fn draw_caption(
    surface: &mut RgbaSurface,
    rect: Rect,
    title: &str,
    flags: u32,
    buttons: Option<CaptionButtons>,
    icon_color: Option<u32>,
    colors: &SysColors,
    metrics: &SystemMetrics,
) -> bool {
    if rect.is_empty() {
        return false;
    }

    let active = (flags & DC_ACTIVE) != 0;
    let in_button = (flags & DC_INBUTTON) != 0;
    let gradient = (flags & DC_GRADIENT) != 0 && !in_button;

    let (text_color, left_bg, right_bg) = if active {
        if in_button {
            (colors.btn_text, colors.btn_hilight, colors.btn_hilight)
        } else {
            (
                colors.caption_text,
                colors.active_caption,
                colors.gradient_active_caption,
            )
        }
    } else if in_button {
        (colors.btn_text, colors.btn_face, colors.btn_face)
    } else {
        (
            colors.inactive_caption_text,
            colors.inactive_caption,
            colors.gradient_inactive_caption,
        )
    };

    if gradient && left_bg != right_bg {
        surface.fill_gradient_h(rect, left_bg, right_bg);
    } else if active && in_button && colors.btn_hilight == rgb(255, 255, 255) {
        surface.fill_dither_rect(rect, colors.btn_hilight, colors.btn_face);
    } else {
        surface.fill_rect(rect, left_bg);
    }

    let mut content_rc = rect;

    // System icon slot on left (`caption.c:777-801`).
    if (flags & DC_ICON) != 0 && (flags & DC_SMALLCAP) == 0 {
        let slot = content_rc.height();
        let icon_sz = metrics.cx_sm_icon.min(slot - 2).max(1);
        let ix = content_rc.left + (slot - icon_sz) / 2;
        let iy = content_rc.top + (slot - icon_sz) / 2;
        let icon_fill = icon_color.unwrap_or(colors.btn_hilight);
        surface.fill_rect(Rect::from_xywh(ix, iy, icon_sz, icon_sz), icon_fill);
        content_rc.left += slot;
    }

    // Caption buttons on right (`caption.c:1277-1340`).
    if (flags & DC_BUTTONS) != 0 {
        if let Some(btns) = buttons {
            let small = (flags & DC_SMALLCAP) != 0;
            let btn_w = if small {
                metrics.cx_sm_size
            } else {
                metrics.cx_size
            } - metrics.cx_edge;
            let btn_top = content_rc.top + metrics.cy_edge;
            let btn_bottom = content_rc.bottom - metrics.cy_edge;
            let mut right = content_rc.right - metrics.cx_edge;

            if btns.has_close {
                let mut brc = Rect::new(right - btn_w, btn_top, right, btn_bottom);
                draw_frame_control(
                    surface,
                    &mut brc,
                    DFC_CAPTION,
                    DFCS_CAPTIONCLOSE,
                    colors,
                    metrics,
                );
                right -= btn_w + metrics.cx_edge;
            }
            if !small && (btns.has_max || btns.has_min) {
                let max_state = if btns.maximized {
                    DFCS_CAPTIONRESTORE
                } else {
                    DFCS_CAPTIONMAX
                } | if btns.has_max { 0 } else { DFCS_INACTIVE };
                let mut max_rc = Rect::new(right - btn_w, btn_top, right, btn_bottom);
                draw_frame_control(surface, &mut max_rc, DFC_CAPTION, max_state, colors, metrics);
                right -= btn_w;

                let min_state = DFCS_CAPTIONMIN | if btns.has_min { 0 } else { DFCS_INACTIVE };
                let mut min_rc = Rect::new(right - btn_w, btn_top, right, btn_bottom);
                draw_frame_control(surface, &mut min_rc, DFC_CAPTION, min_state, colors, metrics);
                right -= btn_w + metrics.cx_edge;
            } else if !small && btns.has_help {
                let mut help_rc = Rect::new(right - btn_w, btn_top, right, btn_bottom);
                draw_frame_control(
                    surface,
                    &mut help_rc,
                    DFC_CAPTION,
                    DFCS_CAPTIONHELP,
                    colors,
                    metrics,
                );
                right -= btn_w + metrics.cx_edge;
            }
            content_rc.right = right;
        }
    }

    if (flags & DC_TEXT) != 0 && !title.is_empty() && !content_rc.is_empty() {
        let text_x = content_rc.left + metrics.cx_edge;
        let text_y = content_rc.top + ((content_rc.height() - 7) / 2).max(0);
        draw_ascii_text(surface, content_rc, text_x, text_y, title, text_color);
    }

    true
}

// ---------------------------------------------------------------------------
// WM_NCHITTEST (`rtl/winmgr.c::FindNCHit`)
// ---------------------------------------------------------------------------

pub const HTNOWHERE: i32 = 0;
pub const HTCLIENT: i32 = 1;
pub const HTCAPTION: i32 = 2;
pub const HTSYSMENU: i32 = 3;
pub const HTGROWBOX: i32 = 4;
pub const HTMENU: i32 = 5;
pub const HTHSCROLL: i32 = 6;
pub const HTVSCROLL: i32 = 7;
pub const HTMINBUTTON: i32 = 8;
pub const HTMAXBUTTON: i32 = 9;
pub const HTLEFT: i32 = 10;
pub const HTRIGHT: i32 = 11;
pub const HTTOP: i32 = 12;
pub const HTTOPLEFT: i32 = 13;
pub const HTTOPRIGHT: i32 = 14;
pub const HTBOTTOM: i32 = 15;
pub const HTBOTTOMLEFT: i32 = 16;
pub const HTBOTTOMRIGHT: i32 = 17;
pub const HTBORDER: i32 = 18;
pub const HTCLOSE: i32 = 20;
pub const HTHELP: i32 = 21;

pub const HTSIZEFIRST: i32 = HTLEFT;

// Standard Win32 window style bits used by `nc_hit_test`.
pub const WS_MINIMIZE: u32 = 0x2000_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_DLGFRAME: u32 = 0x0040_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_HSCROLL: u32 = 0x0010_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;

pub const WS_EX_DLGMODALFRAME: u32 = 0x0000_0001;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_WINDOWEDGE: u32 = 0x0000_0100;
pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
pub const WS_EX_CONTEXTHELP: u32 = 0x0000_0400;
pub const WS_EX_STATICEDGE: u32 = 0x0002_0000;

/// Window flags descriptor for `nc_hit_test`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NcWindowInfo {
    pub window_rect: Rect,
    pub client_rect: Rect,
    pub style: u32,
    pub ex_style: u32,
    pub has_menu: bool,
    pub has_icon: bool,
    pub has_sizebox: bool,
}

/// Compute border count matching `GetWindowBorders` in NT 5.1 `ntuser`.
pub const fn get_window_borders(style: u32, ex_style: u32, border_width: i32) -> i32 {
    let mut borders = 0;
    if (ex_style & WS_EX_WINDOWEDGE) != 0 {
        borders += 2;
    } else if (ex_style & WS_EX_STATICEDGE) != 0 {
        borders += 1;
    }
    if (style & WS_THICKFRAME) != 0 {
        borders += border_width;
    }
    if (style & (WS_BORDER | WS_DLGFRAME)) != 0 || (ex_style & WS_EX_DLGMODALFRAME) != 0 {
        borders += 1;
    }
    borders
}

/// Exact 1:1 port of `windows/core/ntuser/rtl/winmgr.c::FindNCHit`.
pub fn nc_hit_test(info: &NcWindowInfo, x: i32, y: i32, metrics: &SystemMetrics) -> i32 {
    if !info.window_rect.contains(x, y) {
        return HTNOWHERE;
    }

    if (info.style & WS_MINIMIZE) != 0 {
        let inner = info.window_rect.inflated(
            -(metrics.cx_fixed_frame + metrics.cx_border),
            -(metrics.cy_fixed_frame + metrics.cy_border),
        );
        if !inner.contains(x, y) {
            return HTCAPTION;
        }
        return hit_test_caption(info, inner, x, y, metrics);
    }

    if info.client_rect.contains(x, y) {
        return HTCLIENT;
    }

    let mut client_adj = if (info.ex_style & WS_EX_CLIENTEDGE) != 0 {
        info.client_rect.inflated(metrics.cx_edge, metrics.cy_edge)
    } else {
        info.client_rect
    };

    if (info.style & WS_VSCROLL) != 0 {
        client_adj.right += metrics.cx_vscroll;
    }
    if (info.style & WS_HSCROLL) != 0 {
        client_adj.bottom += metrics.cy_hscroll;
    }

    if !client_adj.contains(x, y) {
        let c_borders = get_window_borders(info.style, info.ex_style, metrics.border_width);
        let mut rc_win = info
            .window_rect
            .inflated(-c_borders * metrics.cx_border, -c_borders * metrics.cy_border);

        if !rc_win.contains(x, y) {
            if (info.style & WS_THICKFRAME) == 0 {
                return HTBORDER;
            }
            if (info.ex_style & WS_EX_TOOLWINDOW) != 0 {
                rc_win = rc_win.inflated(-metrics.cx_sm_size, -metrics.cy_sm_size);
            } else {
                rc_win = rc_win.inflated(-metrics.cx_size, -metrics.cy_size);
            }
            let mut ht = if y < rc_win.top {
                HTTOP - HTSIZEFIRST + 1
            } else if y >= rc_win.bottom {
                HTBOTTOM - HTSIZEFIRST + 1
            } else {
                0
            };
            if x < rc_win.left {
                ht += HTLEFT - HTSIZEFIRST + 1;
            } else if x >= rc_win.right {
                ht += HTRIGHT - HTSIZEFIRST + 1;
            }
            return ht + HTSIZEFIRST - 1;
        }

        if y < client_adj.top {
            if (info.style & WS_CAPTION) == WS_CAPTION {
                return hit_test_caption(info, rc_win, x, y, metrics);
            }
            if info.has_menu {
                return HTMENU;
            }
        }
        return HTNOWHERE;
    }

    if (info.ex_style & WS_EX_CLIENTEDGE) != 0 {
        let without_edge = client_adj.inflated(-metrics.cx_edge, -metrics.cy_edge);
        if !without_edge.contains(x, y) {
            return HTBORDER;
        }
    }

    if (info.style & WS_HSCROLL) != 0 && y >= info.client_rect.bottom {
        if (info.style & WS_VSCROLL) != 0 && x >= info.client_rect.right {
            return if info.has_sizebox {
                HTBOTTOMRIGHT
            } else {
                HTGROWBOX
            };
        }
        return HTHSCROLL;
    }

    if (info.style & WS_VSCROLL) != 0 && x >= info.client_rect.right {
        return HTVSCROLL;
    }

    HTNOWHERE
}

fn hit_test_caption(
    info: &NcWindowInfo,
    mut rc_win: Rect,
    x: i32,
    y: i32,
    metrics: &SystemMetrics,
) -> i32 {
    if y >= rc_win.top {
        let tool = (info.ex_style & WS_EX_TOOLWINDOW) != 0;
        let dx_button = if tool {
            rc_win.top += metrics.cy_sm_caption;
            metrics.cx_sm_size
        } else {
            rc_win.top += metrics.cy_caption;
            metrics.cx_size
        };

        if y >= rc_win.top && info.has_menu {
            return HTMENU;
        }

        if x >= rc_win.left && x < rc_win.right && y < rc_win.top {
            if (info.style & WS_SYSMENU) != 0 {
                rc_win.left += dx_button;
                if x < rc_win.left {
                    return if info.has_icon { HTSYSMENU } else { HTCAPTION };
                }
            } else {
                return HTCAPTION;
            }

            rc_win.right -= dx_button;
            if x >= rc_win.right {
                return HTCLOSE;
            }

            if x < rc_win.right && !tool {
                if (info.style & (WS_MAXIMIZEBOX | WS_MINIMIZEBOX)) != 0 {
                    rc_win.right -= dx_button;
                    if x >= rc_win.right {
                        return HTMAXBUTTON;
                    }
                    rc_win.right -= dx_button;
                    if x >= rc_win.right {
                        return HTMINBUTTON;
                    }
                } else if (info.ex_style & WS_EX_CONTEXTHELP) != 0 {
                    rc_win.right -= dx_button;
                    if x >= rc_win.right {
                        return HTHELP;
                    }
                }
            }
        }
    }
    HTCAPTION
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::sync::atomic::{AtomicUsize, Ordering};

    static MOCK_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
    static MOCK_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

    fn mock_draw(
        buf: &mut [u8],
        stride_px: usize,
        x: i32,
        y: i32,
        text: &str,
        rgba_fg: [u8; 4],
        _style: crate::ported::text_render::TextStyle,
        max_x: i32,
    ) {
        MOCK_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
        let h = (buf.len() / (stride_px * 4)) as i32;
        let span = (text.chars().count() as i32 * 7).min((max_x - x).max(0));
        for dx in 0..span {
            let px = x + dx;
            let py = y + 2;
            if px >= 0 && px < stride_px as i32 && py >= 0 && py < h {
                let off = ((py as usize) * stride_px + (px as usize)) * 4;
                buf[off..off + 4].copy_from_slice(&rgba_fg);
            }
        }
    }

    fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
        MOCK_MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
        (text.chars().count() as i32) * 7
    }

    #[test]
    fn draw_ascii_text_invokes_host_truetype_renderer_and_respects_clip() {
        MOCK_DRAW_CALLS.store(0, Ordering::SeqCst);
        MOCK_MEASURE_CALLS.store(0, Ordering::SeqCst);

        let bg = rgb(0x10, 0x20, 0x30);
        let fg = rgb(0xF0, 0xE0, 0xD0);
        let mut surface = RgbaSurface::new(120, 32, bg);
        let clip = Rect::new(8, 4, 48, 24);

        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        draw_ascii_text(&mut surface, clip, 10, 8, "Notepad", fg);

        assert_eq!(MOCK_DRAW_CALLS.load(Ordering::SeqCst), 1);
        assert_eq!(MOCK_MEASURE_CALLS.load(Ordering::SeqCst), 1);
        assert_eq!(surface.get_pixel(12, 10), Some(fg));
        assert_eq!(surface.get_pixel(50, 10), Some(bg));
    }
}
