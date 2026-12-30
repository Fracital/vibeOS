//! Exact Windows shell, desktop, taskbar, Explorer, Start menu, and UI glyph metrics.
//!
//! Ground-truth constants derived from Windows `HKCU\Control Panel\Desktop\WindowMetrics`
//! registry hives (twips / 15 at 96 DPI), `uxtheme` `.msstyles` part sizing, `DUI70` /
//! `UIFILE` layouts, `comctl32.dll` v6 `DrawShadowText`, and WinUI 3 Fluent geometry across
//! Windows 3.1 through Windows 11.
//!
//! Zero external dependencies beyond `vibe-win`.

use vibe_win::dwm_exact::{Rect, Rgba8, Surface};
use vibe_win::native_win_host::WindowsEdition;

/// Win32 `NONCLIENTMETRICS` and DWM frame constants at 96 DPI (1 px = 15 twips).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SystemNonClientMetrics {
    /// Horizontal desktop icon cell spacing (`SM_CXICONSPACING`).
    pub sm_cxiconspacing: i32,
    /// Vertical desktop icon cell spacing (`SM_CYICONSPACING`).
    pub sm_cyiconspacing: i32,
    /// Standard visible window border width (`BorderWidth`, `-15` twips = 1 px).
    pub border_width: i32,
    /// Extra padded resize border (`PaddedBorderWidth`, 0 px classic/XP, 4 px Vista+).
    pub padded_border_width: i32,
    /// Invisible DWM resize margin excluded from `DWMWA_EXTENDED_FRAME_BOUNDS` (7 px Win10/11).
    pub invisible_resize_border: i32,
    /// Standard top-level window caption bar height in pixels.
    pub caption_height: i32,
    /// Small tool-window caption height (`SmCaptionHeight`).
    pub sm_caption_height: i32,
    /// Classic Win32 menu bar height (`MenuHeight`).
    pub menu_height: i32,
    /// Vertical scrollbar width and horizontal scrollbar height (`ScrollWidth` / `ScrollHeight`).
    pub scroll_width: i32,
    pub scroll_height: i32,
    /// Outer top-level window corner radius (0 px classic/Win10, 8 px XP top-only, 7 px Win7, 8 px Win11).
    pub window_corner_radius: i32,
    /// True if only the top two corners of the window frame are rounded (XP Luna).
    pub top_corners_only: bool,
    /// Minimize and maximize caption button width in pixels.
    pub caption_btn_width: i32,
    /// Close caption button width in pixels (wider on Win7 Aero).
    pub caption_close_width: i32,
    /// Caption button height in pixels.
    pub caption_btn_height: i32,
}

impl SystemNonClientMetrics {
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win101 => Self::win101(),
            WindowsEdition::Win31 => Self {
                sm_cxiconspacing: 75,
                sm_cyiconspacing: 68,
                border_width: 3,
                padded_border_width: 0,
                invisible_resize_border: 0,
                caption_height: 18,
                sm_caption_height: 15,
                menu_height: 18,
                scroll_width: 16,
                scroll_height: 16,
                window_corner_radius: 0,
                top_corners_only: false,
                caption_btn_width: 18,
                caption_close_width: 18,
                caption_btn_height: 18,
            },
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4 => Self {
                sm_cxiconspacing: 75,
                sm_cyiconspacing: 75,
                border_width: 1,
                padded_border_width: 0,
                invisible_resize_border: 0,
                caption_height: 18,
                sm_caption_height: 15,
                menu_height: 18,
                scroll_width: 16,
                scroll_height: 16,
                window_corner_radius: 0,
                top_corners_only: false,
                caption_btn_width: 16,
                caption_close_width: 16,
                caption_btn_height: 14,
            },
            WindowsEdition::Win2000 => Self {
                sm_cxiconspacing: 75,
                sm_cyiconspacing: 75,
                border_width: 1,
                padded_border_width: 0,
                invisible_resize_border: 0,
                caption_height: 18,
                sm_caption_height: 12,
                menu_height: 18,
                scroll_width: 16,
                scroll_height: 16,
                window_corner_radius: 0,
                top_corners_only: false,
                caption_btn_width: 16,
                caption_close_width: 16,
                caption_btn_height: 14,
            },
            WindowsEdition::WinXp => Self {
                sm_cxiconspacing: 75,
                sm_cyiconspacing: 75,
                border_width: 1,
                padded_border_width: 0,
                invisible_resize_border: 0,
                caption_height: 26,
                sm_caption_height: 17,
                menu_height: 20,
                scroll_width: 17,
                scroll_height: 17,
                window_corner_radius: 8,
                top_corners_only: true,
                caption_btn_width: 21,
                caption_close_width: 21,
                caption_btn_height: 21,
            },
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self {
                sm_cxiconspacing: 74,
                sm_cyiconspacing: 94,
                border_width: 1,
                padded_border_width: 4,
                invisible_resize_border: 0,
                caption_height: 28,
                sm_caption_height: 19,
                menu_height: 20,
                scroll_width: 17,
                scroll_height: 17,
                window_corner_radius: 7,
                top_corners_only: false,
                caption_btn_width: 29,
                caption_close_width: 49,
                caption_btn_height: 20,
            },
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => Self {
                sm_cxiconspacing: 74,
                sm_cyiconspacing: 94,
                border_width: 1,
                padded_border_width: 4,
                invisible_resize_border: 7,
                caption_height: 30,
                sm_caption_height: 19,
                menu_height: 20,
                scroll_width: 17,
                scroll_height: 17,
                window_corner_radius: 0,
                top_corners_only: false,
                caption_btn_width: 46,
                caption_close_width: 46,
                caption_btn_height: 30,
            },
            WindowsEdition::Win11 => Self {
                sm_cxiconspacing: 76,
                sm_cyiconspacing: 96,
                border_width: 1,
                padded_border_width: 4,
                invisible_resize_border: 7,
                caption_height: 32,
                sm_caption_height: 19,
                menu_height: 20,
                scroll_width: 17,
                scroll_height: 17,
                window_corner_radius: 8,
                top_corners_only: false,
                caption_btn_width: 46,
                caption_close_width: 46,
                caption_btn_height: 32,
            },
        }
    }

    /// Windows 1.01 non-client metrics matching `electronWindowsBridge.ts:1103-1120`.
    pub const fn win101() -> Self {
        Self {
            sm_cxiconspacing: 75,
            sm_cyiconspacing: 68,
            border_width: 2,
            padded_border_width: 0,
            invisible_resize_border: 0,
            caption_height: 20,
            sm_caption_height: 15,
            menu_height: 18,
            scroll_width: 16,
            scroll_height: 16,
            window_corner_radius: 0,
            top_corners_only: false,
            caption_btn_width: 18,
            caption_close_width: 18,
            caption_btn_height: 18,
        }
    }

    /// Returns the vertical scrollbar width (`SM_CXVSCROLL`) scaled to `dpi` (`96/120/144/192`).
    #[allow(dead_code)]
    pub const fn scroll_width_for_dpi(&self, dpi: u32) -> i32 {
        scale_px_for_dpi(self.scroll_width, dpi)
    }

    /// Returns the horizontal scrollbar height (`SM_CYHSCROLL`) scaled to `dpi` (`96/120/144/192`).
    #[allow(dead_code)]
    pub const fn scroll_height_for_dpi(&self, dpi: u32) -> i32 {
        scale_px_for_dpi(self.scroll_height, dpi)
    }
}

/// Scales a 96 DPI logical pixel metric to `dpi` using Win32 `MulDiv(px, dpi, 96)` rounding.
#[allow(dead_code)]
#[inline]
pub const fn scale_px_for_dpi(px_96: i32, dpi: u32) -> i32 {
    let eff_dpi = if dpi == 0 { 96 } else { dpi } as i64;
    if px_96 >= 0 {
        ((px_96 as i64 * eff_dpi + 48) / 96) as i32
    } else {
        -((((-px_96) as i64 * eff_dpi + 48) / 96) as i32)
    }
}

/// Converts Win32 Dialog Template Units `(dlu_x, dlu_y)` to pixels at `dpi` using standard
/// 8pt MS Shell Dlg base units (`6 x 13` at 96 DPI: `50 x 14 DLU = 75 x 23 px`).
#[allow(dead_code)]
#[inline]
pub const fn dlu_to_px(dlu_x: i32, dlu_y: i32, dpi: u32) -> (i32, i32) {
    let eff_dpi = if dpi == 0 { 96 } else { dpi } as i64;
    let px_x = ((dlu_x as i64 * 6 * eff_dpi + 192) / 384) as i32;
    let px_y = ((dlu_y as i64 * 13 * eff_dpi + 384) / 768) as i32;
    (px_x, px_y)
}

/// Standard Win32 common dialog pushbutton row metrics (OK / Cancel / Apply).
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommonDialogButtonMetrics {
    pub button_width: i32,
    pub button_height: i32,
    pub button_gap: i32,
    pub right_margin: i32,
    pub bottom_margin: i32,
}

impl CommonDialogButtonMetrics {
    /// Returns DPI-scaled common dialog pushbutton metrics (`50x14 DLU = 75x23 px` at 96 DPI).
    #[allow(dead_code)]
    pub const fn for_dpi(dpi: u32) -> Self {
        let (button_width, button_height) = dlu_to_px(50, 14, dpi);
        Self {
            button_width,
            button_height,
            button_gap: scale_px_for_dpi(8, dpi),
            right_margin: scale_px_for_dpi(12, dpi),
            bottom_margin: scale_px_for_dpi(12, dpi),
        }
    }

    /// Computes right-aligned horizontal rectangles for `count` buttons (e.g. OK, Cancel, Apply)
    /// inside a dialog client rectangle of `(dialog_w, dialog_h)`.
    #[allow(dead_code)]
    pub fn layout_row_right_aligned(&self, dialog_w: i32, dialog_h: i32, count: usize) -> Vec<Rect> {
        let mut out = Vec::with_capacity(count);
        if count == 0 {
            return out;
        }
        let btn_y = (dialog_h - self.bottom_margin - self.button_height).max(0);
        let total_w = (count as i32) * self.button_width
            + ((count - 1) as i32) * self.button_gap;
        let start_x = (dialog_w - self.right_margin - total_w).max(self.right_margin);
        for i in 0..count {
            let x = start_x + (i as i32) * (self.button_width + self.button_gap);
            out.push(Rect::new(x, btn_y, self.button_width, self.button_height));
        }
        out
    }
}

/// 5x5 Gaussian-weighted shadow kernel matching `comctl32.dll` v6 `DrawShadowText`.
///
/// Separable outer product of `[1, 4, 6, 4, 1]` (sum = 256) yields a soft `sigma ~= 1.0`
/// halo with smooth outer falloff, avoiding harsh 1 px opaque black text duplicates.
pub const DRAW_SHADOW_KERNEL_5X5: [[u8; 5]; 5] = [
    [1, 4, 6, 4, 1],
    [4, 16, 24, 16, 4],
    [6, 24, 36, 24, 6],
    [4, 16, 24, 16, 4],
    [1, 4, 6, 4, 1],
];

/// Sum of weights in [`DRAW_SHADOW_KERNEL_5X5`].
pub const DRAW_SHADOW_KERNEL_5X5_SUM: u32 = 256;

/// 3x3 Gaussian-weighted shadow kernel (outer product of `[1, 2, 1]`, sum = 16)
/// for tighter shadows such as XP Luna titlebar text or compact labels.
pub const DRAW_SHADOW_KERNEL_3X3: [[u8; 3]; 3] = [
    [1, 2, 1],
    [2, 4, 2],
    [1, 2, 1],
];

/// Sum of weights in [`DRAW_SHADOW_KERNEL_3X3`].
pub const DRAW_SHADOW_KERNEL_3X3_SUM: u32 = 16;

/// Kernel size selector for `DrawShadowText`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShadowKernelSize {
    None,
    Gaussian3x3,
    Gaussian5x5,
}

/// `comctl32.dll` v6 `DrawShadowText` parameters for desktop icon labels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DrawShadowTextParams {
    /// True when transparent drop-shadow labels are active (XP+).
    pub enabled: bool,
    /// Convolution kernel used to soften the glyph alpha mask.
    pub kernel: ShadowKernelSize,
    /// Primary shadow offset in pixels (typically `(0, 1)` on Win7/10/11, `(1, 1)` on XP).
    pub primary_offset_x: i32,
    pub primary_offset_y: i32,
    /// Optional secondary offset weight in `[0, 255]` applied at `(1, 1)` for Aero dual-tap softness.
    pub secondary_offset_x: i32,
    pub secondary_offset_y: i32,
    pub secondary_weight: u8,
    /// Shadow RGB color and peak alpha (soft falloff, never 255).
    pub shadow_color: Rgba8,
    /// Extra glow boost multiplier in 8.8 fixed point (`256` = 1.0x, `320` = 1.25x).
    pub intensity_fp8: u16,
}

impl DrawShadowTextParams {
    pub const fn disabled() -> Self {
        Self {
            enabled: false,
            kernel: ShadowKernelSize::None,
            primary_offset_x: 0,
            primary_offset_y: 0,
            secondary_offset_x: 0,
            secondary_offset_y: 0,
            secondary_weight: 0,
            shadow_color: Rgba8::new(0, 0, 0, 0),
            intensity_fp8: 256,
        }
    }

    /// Convolves a single-channel 8-bit glyph coverage bitmap into a padded soft shadow mask.
    ///
    /// Returns `(shadow_alpha, out_w, out_h, pad_x, pad_y)` where `(pad_x, pad_y)` is the
    /// origin shift to subtract when blitting at `(x + primary_offset_x, y + primary_offset_y)`.
    pub fn convolve_mask(
        &self,
        glyph_cov: &[u8],
        glyph_w: usize,
        glyph_h: usize,
    ) -> (Vec<u8>, usize, usize, i32, i32) {
        if !self.enabled || glyph_w == 0 || glyph_h == 0 || glyph_cov.len() < glyph_w * glyph_h {
            return (Vec::new(), 0, 0, 0, 0);
        }

        let radius: usize = match self.kernel {
            ShadowKernelSize::None => return (Vec::new(), 0, 0, 0, 0),
            ShadowKernelSize::Gaussian3x3 => 1,
            ShadowKernelSize::Gaussian5x5 => 2,
        };

        let out_w = glyph_w + radius * 2;
        let out_h = glyph_h + radius * 2;
        let mut out = vec![0u8; out_w * out_h];

        let max_alpha = self.shadow_color.a as u32;
        let intensity = self.intensity_fp8 as u32;

        for oy in 0..out_h {
            for ox in 0..out_w {
                let mut acc: u32 = 0;
                match self.kernel {
                    ShadowKernelSize::Gaussian5x5 => {
                        for ky in 0..5usize {
                            let sy = oy as isize + ky as isize - 4;
                            if sy < 0 || sy >= glyph_h as isize {
                                continue;
                            }
                            let row = (sy as usize) * glyph_w;
                            for kx in 0..5usize {
                                let sx = ox as isize + kx as isize - 4;
                                if sx < 0 || sx >= glyph_w as isize {
                                    continue;
                                }
                                let c = glyph_cov[row + sx as usize] as u32;
                                acc += c * DRAW_SHADOW_KERNEL_5X5[ky][kx] as u32;
                            }
                        }
                        acc = (acc + (DRAW_SHADOW_KERNEL_5X5_SUM / 2)) / DRAW_SHADOW_KERNEL_5X5_SUM;
                    }
                    ShadowKernelSize::Gaussian3x3 => {
                        for ky in 0..3usize {
                            let sy = oy as isize + ky as isize - 2;
                            if sy < 0 || sy >= glyph_h as isize {
                                continue;
                            }
                            let row = (sy as usize) * glyph_w;
                            for kx in 0..3usize {
                                let sx = ox as isize + kx as isize - 2;
                                if sx < 0 || sx >= glyph_w as isize {
                                    continue;
                                }
                                let c = glyph_cov[row + sx as usize] as u32;
                                acc += c * DRAW_SHADOW_KERNEL_3X3[ky][kx] as u32;
                            }
                        }
                        acc = (acc + (DRAW_SHADOW_KERNEL_3X3_SUM / 2)) / DRAW_SHADOW_KERNEL_3X3_SUM;
                    }
                    ShadowKernelSize::None => {}
                }

                // Scale by intensity_fp8 and peak shadow alpha, clamped below 255 for soft halo.
                let boosted = ((acc * intensity + 128) >> 8).min(255);
                let final_a = ((boosted * max_alpha + 127) / 255).min(max_alpha);
                out[oy * out_w + ox] = final_a as u8;
            }
        }

        (out, out_w, out_h, radius as i32, radius as i32)
    }

    /// Blits a soft `DrawShadowText` shadow pass followed by the crisp foreground glyph mask
    /// onto `surf`.
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub fn blit_glyph_with_shadow(
        &self,
        surf: &mut Surface,
        x: i32,
        y: i32,
        glyph_cov: &[u8],
        glyph_w: usize,
        glyph_h: usize,
        text_color: Rgba8,
        clip_max_x: i32,
    ) {
        if glyph_w == 0 || glyph_h == 0 || glyph_cov.len() < glyph_w * glyph_h {
            return;
        }

        if self.enabled {
            let (shadow_mask, sw, sh, pad_x, pad_y) = self.convolve_mask(glyph_cov, glyph_w, glyph_h);
            if !shadow_mask.is_empty() {
                let sx0 = x + self.primary_offset_x - pad_x;
                let sy0 = y + self.primary_offset_y - pad_y;
                for sy in 0..sh {
                    let py = sy0 + sy as i32;
                    if py < 0 || py >= surf.height as i32 {
                        continue;
                    }
                    let row = sy * sw;
                    for sx in 0..sw {
                        let px = sx0 + sx as i32;
                        if px < 0 || px >= clip_max_x || px >= surf.width as i32 {
                            continue;
                        }
                        let a = shadow_mask[row + sx];
                        if a > 0 {
                            surf.blend_pixel(
                                px,
                                py,
                                Rgba8::new(self.shadow_color.r, self.shadow_color.g, self.shadow_color.b, a),
                            );
                        }
                    }
                }

                if self.secondary_weight > 0 {
                    let sx1 = x + self.secondary_offset_x - pad_x;
                    let sy1 = y + self.secondary_offset_y - pad_y;
                    let w2 = self.secondary_weight as u32;
                    for sy in 0..sh {
                        let py = sy1 + sy as i32;
                        if py < 0 || py >= surf.height as i32 {
                            continue;
                        }
                        let row = sy * sw;
                        for sx in 0..sw {
                            let px = sx1 + sx as i32;
                            if px < 0 || px >= clip_max_x || px >= surf.width as i32 {
                                continue;
                            }
                            let a = ((shadow_mask[row + sx] as u32 * w2 + 127) / 255) as u8;
                            if a > 0 {
                                surf.blend_pixel(
                                    px,
                                    py,
                                    Rgba8::new(self.shadow_color.r, self.shadow_color.g, self.shadow_color.b, a),
                                );
                            }
                        }
                    }
                }
            }
        }

        // Foreground glyph pass.
        for gy in 0..glyph_h {
            let py = y + gy as i32;
            if py < 0 || py >= surf.height as i32 {
                continue;
            }
            let row = gy * glyph_w;
            for gx in 0..glyph_w {
                let px = x + gx as i32;
                if px < 0 || px >= clip_max_x || px >= surf.width as i32 {
                    continue;
                }
                let cov = glyph_cov[row + gx];
                if cov > 0 {
                    let a = ((cov as u32 * text_color.a as u32 + 127) / 255) as u8;
                    if a > 0 {
                        surf.blend_pixel(px, py, Rgba8::new(text_color.r, text_color.g, text_color.b, a));
                    }
                }
            }
        }
    }
}

/// Desktop icon grid and label layout metrics (`SysListView32` desktop view).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DesktopIconMetrics {
    /// Icon bitmap square size in pixels (32 px classic/XP, 48 px Vista/7/10/11 medium icons).
    pub icon_size: i32,
    /// Maximum visible opaque glyph extent inside `icon_size` (real Win10/11 48px `.ico` frames
    /// carry ~4-6 px internal transparent margin so unpadded square PNGs are scaled down to fit).
    pub icon_visual_max_px: i32,
    /// Grid cell width in pixels (75 px classic/XP, 74 px Win7/10, 76 px Win11).
    pub cell_width: i32,
    /// Grid cell height in pixels (68 px Win3.1, 75 px 95-XP, 94 px Win7/10, 96 px Win11).
    pub cell_height: i32,
    /// Top-left desktop work-area padding in pixels.
    pub desktop_pad_left: i32,
    pub desktop_pad_top: i32,
    /// Vertical gap between icon bottom and first line of label text (4 px).
    pub icon_to_label_gap: i32,
    /// Maximum wrapped label lines before ellipsis.
    pub max_label_lines: u8,
    /// Maximum pixel width for wrapping a label line inside the cell.
    pub label_wrap_width: i32,
    /// Line-to-line vertical advance for wrapped labels.
    pub label_line_height: i32,
    /// Canonical Windows UI font family name.
    pub font_family: &'static str,
    /// Exact font pixel height at 96 DPI (Tahoma 11 px on XP, Segoe UI 12 px on Win7/10/11).
    pub font_size_px: f32,
    /// Unselected label text color.
    pub label_color: Rgba8,
    /// Opaque label background used on Win3.1 through Win2000; `None` on XP+ (transparent).
    pub opaque_label_bg: Option<Rgba8>,
    /// Selection highlight box corner radius.
    pub selection_radius: i32,
    /// Selection highlight fill and 1 px outline.
    pub selection_fill: Rgba8,
    pub selection_border: Rgba8,
    /// Hover highlight fill and 1 px outline.
    pub hover_fill: Rgba8,
    pub hover_border: Rgba8,
    /// `DrawShadowText` soft Gaussian shadow configuration.
    pub shadow: DrawShadowTextParams,
}

impl DesktopIconMetrics {
    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win101 => Self::win101(),
            WindowsEdition::Win31 => Self {
                icon_size: 32,
                icon_visual_max_px: 32,
                cell_width: 75,
                cell_height: 68,
                desktop_pad_left: 8,
                desktop_pad_top: 8,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 71,
                label_line_height: 13,
                font_family: "MS Sans Serif",
                font_size_px: 11.0,
                label_color: Rgba8::new(0, 0, 0, 255),
                opaque_label_bg: Some(Rgba8::new(255, 255, 255, 255)),
                selection_radius: 0,
                selection_fill: Rgba8::new(0, 0, 128, 255),
                selection_border: Rgba8::new(0, 0, 128, 255),
                hover_fill: Rgba8::new(0, 0, 0, 0),
                hover_border: Rgba8::new(0, 0, 0, 0),
                shadow: DrawShadowTextParams::disabled(),
            },
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinNt4 => Self {
                icon_size: 32,
                icon_visual_max_px: 32,
                cell_width: 75,
                cell_height: 75,
                desktop_pad_left: 8,
                desktop_pad_top: 8,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 71,
                label_line_height: 13,
                font_family: "MS Sans Serif",
                font_size_px: 11.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                opaque_label_bg: Some(Rgba8::new(0, 128, 128, 255)),
                selection_radius: 0,
                selection_fill: Rgba8::new(0, 0, 128, 255),
                selection_border: Rgba8::new(255, 255, 0, 180),
                hover_fill: Rgba8::new(0, 0, 0, 0),
                hover_border: Rgba8::new(0, 0, 0, 0),
                shadow: DrawShadowTextParams::disabled(),
            },
            WindowsEdition::WinMe => Self {
                icon_size: 32,
                icon_visual_max_px: 32,
                cell_width: 75,
                cell_height: 75,
                desktop_pad_left: 8,
                desktop_pad_top: 8,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 71,
                label_line_height: 13,
                font_family: "MS Sans Serif",
                font_size_px: 11.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                // Matches Windows Me default blue desktop (#3A6EA5) instead of Win95/98 teal.
                opaque_label_bg: Some(Rgba8::new(58, 110, 165, 255)),
                selection_radius: 0,
                selection_fill: Rgba8::new(10, 36, 106, 255),
                selection_border: Rgba8::new(255, 255, 0, 180),
                hover_fill: Rgba8::new(0, 0, 0, 0),
                hover_border: Rgba8::new(0, 0, 0, 0),
                shadow: DrawShadowTextParams::disabled(),
            },
            WindowsEdition::Win2000 => Self {
                icon_size: 32,
                icon_visual_max_px: 32,
                cell_width: 75,
                cell_height: 75,
                desktop_pad_left: 8,
                desktop_pad_top: 8,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 71,
                label_line_height: 13,
                font_family: "Tahoma",
                font_size_px: 11.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                opaque_label_bg: Some(Rgba8::new(58, 110, 165, 255)),
                selection_radius: 0,
                selection_fill: Rgba8::new(10, 36, 106, 255),
                selection_border: Rgba8::new(255, 255, 255, 160),
                hover_fill: Rgba8::new(0, 0, 0, 0),
                hover_border: Rgba8::new(0, 0, 0, 0),
                shadow: DrawShadowTextParams::disabled(),
            },
            WindowsEdition::WinXp => Self {
                icon_size: 32,
                icon_visual_max_px: 32,
                cell_width: 75,
                cell_height: 75,
                desktop_pad_left: 6,
                desktop_pad_top: 6,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 71,
                label_line_height: 13,
                font_family: "Tahoma",
                font_size_px: 11.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                opaque_label_bg: None,
                selection_radius: 0,
                selection_fill: Rgba8::new(49, 106, 197, 196),
                selection_border: Rgba8::new(49, 106, 197, 255),
                hover_fill: Rgba8::new(255, 255, 255, 24),
                hover_border: Rgba8::new(255, 255, 255, 64),
                shadow: DrawShadowTextParams {
                    enabled: true,
                    kernel: ShadowKernelSize::Gaussian5x5,
                    primary_offset_x: 1,
                    primary_offset_y: 1,
                    secondary_offset_x: 0,
                    secondary_offset_y: 1,
                    secondary_weight: 96,
                    shadow_color: Rgba8::new(0, 0, 0, 175),
                    intensity_fp8: 296,
                },
            },
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self {
                icon_size: 48,
                icon_visual_max_px: 44,
                cell_width: 74,
                cell_height: 94,
                desktop_pad_left: 6,
                desktop_pad_top: 6,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 70,
                label_line_height: 15,
                font_family: "Segoe UI",
                font_size_px: 12.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                opaque_label_bg: None,
                selection_radius: 3,
                selection_fill: Rgba8::new(178, 214, 255, 92),
                selection_border: Rgba8::new(150, 200, 255, 204),
                hover_fill: Rgba8::new(255, 255, 255, 42),
                hover_border: Rgba8::new(255, 255, 255, 118),
                shadow: DrawShadowTextParams {
                    enabled: true,
                    kernel: ShadowKernelSize::Gaussian5x5,
                    primary_offset_x: 0,
                    primary_offset_y: 1,
                    secondary_offset_x: 1,
                    secondary_offset_y: 1,
                    secondary_weight: 112,
                    shadow_color: Rgba8::new(0, 0, 0, 185),
                    intensity_fp8: 312,
                },
            },
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => Self {
                icon_size: 48,
                icon_visual_max_px: 40,
                cell_width: 74,
                cell_height: 94,
                desktop_pad_left: 6,
                desktop_pad_top: 6,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 70,
                label_line_height: 15,
                font_family: "Segoe UI",
                font_size_px: 12.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                opaque_label_bg: None,
                selection_radius: 0,
                selection_fill: Rgba8::new(102, 178, 255, 78),
                selection_border: Rgba8::new(142, 204, 255, 188),
                hover_fill: Rgba8::new(255, 255, 255, 34),
                hover_border: Rgba8::new(255, 255, 255, 92),
                shadow: DrawShadowTextParams {
                    enabled: true,
                    kernel: ShadowKernelSize::Gaussian5x5,
                    primary_offset_x: 0,
                    primary_offset_y: 1,
                    secondary_offset_x: 1,
                    secondary_offset_y: 1,
                    secondary_weight: 84,
                    shadow_color: Rgba8::new(0, 0, 0, 165),
                    intensity_fp8: 288,
                },
            },
            WindowsEdition::Win11 => Self {
                icon_size: 48,
                icon_visual_max_px: 40,
                cell_width: 76,
                cell_height: 96,
                desktop_pad_left: 4,
                desktop_pad_top: 4,
                icon_to_label_gap: 4,
                max_label_lines: 2,
                label_wrap_width: 72,
                label_line_height: 15,
                font_family: "Segoe UI Variable",
                font_size_px: 12.0,
                label_color: Rgba8::new(255, 255, 255, 255),
                opaque_label_bg: None,
                selection_radius: 4,
                selection_fill: Rgba8::new(255, 255, 255, 56),
                selection_border: Rgba8::new(255, 255, 255, 136),
                hover_fill: Rgba8::new(255, 255, 255, 30),
                hover_border: Rgba8::new(255, 255, 255, 76),
                shadow: DrawShadowTextParams {
                    enabled: true,
                    kernel: ShadowKernelSize::Gaussian5x5,
                    primary_offset_x: 0,
                    primary_offset_y: 1,
                    secondary_offset_x: 1,
                    secondary_offset_y: 1,
                    secondary_weight: 108,
                    shadow_color: Rgba8::new(0, 0, 0, 212),
                    intensity_fp8: 312,
                },
            },
        }
    }

    /// Windows 1.01 desktop icon metrics matching `electronWindowsBridge.ts:1103-1120`.
    #[allow(dead_code)]
    pub const fn win101() -> Self {
        Self {
            icon_size: 32,
            icon_visual_max_px: 32,
            cell_width: 75,
            cell_height: 68,
            desktop_pad_left: 8,
            desktop_pad_top: 8,
            icon_to_label_gap: 4,
            max_label_lines: 2,
            label_wrap_width: 71,
            label_line_height: 13,
            font_family: "System",
            font_size_px: 12.0,
            label_color: Rgba8::new(0, 0, 0, 255),
            opaque_label_bg: Some(Rgba8::new(255, 255, 255, 255)),
            selection_radius: 0,
            selection_fill: Rgba8::new(0, 0, 0, 255),
            selection_border: Rgba8::new(0, 0, 0, 255),
            hover_fill: Rgba8::new(0, 0, 0, 0),
            hover_border: Rgba8::new(0, 0, 0, 0),
            shadow: DrawShadowTextParams::disabled(),
        }
    }

    /// Computes the `(col, row)` cell rectangle on the desktop for a 0-based icon index
    /// flowing top-to-bottom within `work_height`.
    #[allow(dead_code)]
    pub fn cell_rect_for_index(&self, index: usize, work_height: i32) -> Rect {
        let usable_h = (work_height - self.desktop_pad_top * 2).max(self.cell_height);
        let rows_per_col = (usable_h / self.cell_height).max(1) as usize;
        let col = (index / rows_per_col) as i32;
        let row = (index % rows_per_col) as i32;
        Rect::new(
            self.desktop_pad_left + col * self.cell_width,
            self.desktop_pad_top + row * self.cell_height,
            self.cell_width,
            self.cell_height,
        )
    }

    /// Returns the centered icon bitmap rectangle inside a desktop cell.
    #[allow(dead_code)]
    pub const fn icon_rect_in_cell(&self, cell: Rect) -> Rect {
        let ix = cell.x + (cell.w - self.icon_size) / 2;
        let iy = cell.y + 4;
        Rect::new(ix, iy, self.icon_size, self.icon_size)
    }

    /// Returns the top Y coordinate for the first label line inside a desktop cell.
    #[allow(dead_code)]
    pub const fn label_top_in_cell(&self, cell: Rect) -> i32 {
        cell.y + 4 + self.icon_size + self.icon_to_label_gap
    }
}

/// Top border composition for the Windows taskbar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TaskbarTopBorder {
    /// Height in pixels (0 for Win3.1, 1 for Win10/11, 2 for classic/XP/Win7).
    pub thickness: i32,
    /// Topmost 1 px outer line color.
    pub outer: Rgba8,
    /// Second 1 px inner bevel or glass highlight color (ignored when `thickness < 2`).
    pub inner: Rgba8,
}

/// Exact taskbar and notification area geometry per Windows edition.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TaskbarMetrics {
    /// Total taskbar height in pixels (0 Win3.1, 28 classic, 30 XP, 40 Win7/10, 48 Win11).
    pub height: i32,
    /// Exact top edge border composition.
    pub top_border: TaskbarTopBorder,
    /// Start button / orb width and height.
    pub start_width: i32,
    pub start_height: i32,
    /// Left offset for left-aligned Start buttons.
    pub start_offset_x: i32,
    /// Pixels the Start orb overflows above the taskbar top edge (4 px on Win7 Aero).
    pub start_overflow_top: i32,
    /// True when Start and pinned apps are horizontally centered (Win11).
    pub centered_task_group: bool,
    /// Search box / pill width on the taskbar (0 if absent).
    pub search_width: i32,
    /// Pinned / running icon slot width and height.
    pub pinned_slot_width: i32,
    pub pinned_slot_height: i32,
    /// Pinned icon bitmap size (16 px classic/XP, 32 px Win7, 24 px Win10/11).
    pub pinned_icon_size: i32,
    /// Horizontal gap between pinned slots.
    pub pinned_slot_gap: i32,
    /// Width of each system tray notification icon slot.
    pub tray_icon_slot_width: i32,
    /// Width of the Show Desktop peek sliver at the far right edge.
    pub show_desktop_width: i32,
    /// Clock container width in pixels.
    pub clock_width: i32,
    /// True when the clock renders time over date on two stacked lines.
    pub clock_two_line: bool,
    /// Clock time line font size in pixels.
    pub clock_time_font_px: f32,
    /// Clock date line font size in pixels (0.0 when single-line).
    pub clock_date_font_px: f32,
    /// Top Y offset (relative to taskbar top) for the time line.
    pub clock_time_y: i32,
    /// Top Y offset (relative to taskbar top) for the date line.
    pub clock_date_y: i32,
}

impl TaskbarMetrics {
    /// Windows 1.01 taskbar metrics (`taskbarHeight: 0`), matching `electronWindowsBridge.ts:1103-1120`.
    #[allow(dead_code)]
    pub const fn win101() -> Self {
        Self::for_edition(WindowsEdition::Win31)
    }

    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win101 => Self::win101(),
            WindowsEdition::Win31 => Self {
                height: 0,
                top_border: TaskbarTopBorder {
                    thickness: 0,
                    outer: Rgba8::new(0, 0, 0, 0),
                    inner: Rgba8::new(0, 0, 0, 0),
                },
                start_width: 0,
                start_height: 0,
                start_offset_x: 0,
                start_overflow_top: 0,
                centered_task_group: false,
                search_width: 0,
                pinned_slot_width: 0,
                pinned_slot_height: 0,
                pinned_icon_size: 0,
                pinned_slot_gap: 0,
                tray_icon_slot_width: 0,
                show_desktop_width: 0,
                clock_width: 0,
                clock_two_line: false,
                clock_time_font_px: 0.0,
                clock_date_font_px: 0.0,
                clock_time_y: 0,
                clock_date_y: 0,
            },
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => Self {
                height: 28,
                top_border: TaskbarTopBorder {
                    thickness: 2,
                    outer: Rgba8::new(223, 223, 223, 255),
                    inner: Rgba8::new(255, 255, 255, 255),
                },
                start_width: 54,
                start_height: 22,
                start_offset_x: 2,
                start_overflow_top: 0,
                centered_task_group: false,
                search_width: 0,
                pinned_slot_width: 160,
                pinned_slot_height: 22,
                pinned_icon_size: 16,
                pinned_slot_gap: 3,
                tray_icon_slot_width: 18,
                show_desktop_width: 0,
                clock_width: 64,
                clock_two_line: false,
                clock_time_font_px: 11.0,
                clock_date_font_px: 0.0,
                clock_time_y: 8,
                clock_date_y: 0,
            },
            WindowsEdition::WinXp => Self {
                height: 30,
                top_border: TaskbarTopBorder {
                    thickness: 2,
                    // XP Luna glossy top bevel: #3168D5 outer + #4993E6 inner highlight.
                    outer: Rgba8::new(0x31, 0x68, 0xD5, 255),
                    inner: Rgba8::new(0x49, 0x93, 0xE6, 255),
                },
                start_width: 98,
                start_height: 30,
                start_offset_x: 0,
                start_overflow_top: 0,
                centered_task_group: false,
                search_width: 0,
                pinned_slot_width: 156,
                pinned_slot_height: 24,
                pinned_icon_size: 16,
                pinned_slot_gap: 2,
                tray_icon_slot_width: 20,
                show_desktop_width: 0,
                clock_width: 68,
                clock_two_line: false,
                clock_time_font_px: 11.0,
                clock_date_font_px: 0.0,
                clock_time_y: 9,
                clock_date_y: 0,
            },
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self {
                height: 40,
                top_border: TaskbarTopBorder {
                    thickness: 2,
                    // Win7 Aero: 1px rgba(0,0,0,0.45) outer + 1px rgba(255,255,255,0.35) inner.
                    outer: Rgba8::new(0, 0, 0, 115),
                    inner: Rgba8::new(255, 255, 255, 89),
                },
                start_width: 54,
                start_height: 44,
                start_offset_x: 2,
                start_overflow_top: 4,
                centered_task_group: false,
                search_width: 0,
                pinned_slot_width: 60,
                pinned_slot_height: 40,
                pinned_icon_size: 32,
                pinned_slot_gap: 2,
                tray_icon_slot_width: 24,
                show_desktop_width: 15,
                clock_width: 74,
                clock_two_line: true,
                clock_time_font_px: 11.5,
                clock_date_font_px: 11.0,
                clock_time_y: 5,
                clock_date_y: 20,
            },
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => Self {
                height: 40,
                top_border: TaskbarTopBorder {
                    thickness: 1,
                    // Win10 Acrylic: 1px rgba(255,255,255,0.06) subtle hairline.
                    outer: Rgba8::new(255, 255, 255, 15),
                    inner: Rgba8::new(0, 0, 0, 0),
                },
                start_width: 48,
                start_height: 40,
                start_offset_x: 0,
                start_overflow_top: 0,
                centered_task_group: false,
                search_width: 240,
                pinned_slot_width: 48,
                pinned_slot_height: 40,
                pinned_icon_size: 24,
                pinned_slot_gap: 0,
                tray_icon_slot_width: 24,
                show_desktop_width: 5,
                clock_width: 72,
                clock_two_line: true,
                clock_time_font_px: 12.0,
                clock_date_font_px: 11.5,
                clock_time_y: 5,
                clock_date_y: 20,
            },
            WindowsEdition::Win11 => Self {
                height: 48,
                top_border: TaskbarTopBorder {
                    thickness: 1,
                    // Win11 Mica: 1px rgba(255,255,255,0.08) top edge.
                    outer: Rgba8::new(255, 255, 255, 20),
                    inner: Rgba8::new(0, 0, 0, 0),
                },
                start_width: 40,
                start_height: 40,
                start_offset_x: 0,
                start_overflow_top: 0,
                centered_task_group: true,
                search_width: 136,
                pinned_slot_width: 44,
                pinned_slot_height: 40,
                pinned_icon_size: 24,
                pinned_slot_gap: 4,
                tray_icon_slot_width: 28,
                show_desktop_width: 5,
                clock_width: 78,
                clock_two_line: true,
                clock_time_font_px: 12.0,
                clock_date_font_px: 11.5,
                clock_time_y: 8,
                clock_date_y: 24,
            },
        }
    }

    /// Computes the Start button or orb bounding rectangle for a screen of `(screen_w, screen_h)`.
    #[allow(dead_code)]
    pub fn start_button_rect(&self, screen_w: i32, screen_h: i32, pinned_count: usize) -> Rect {
        if self.height <= 0 {
            return Rect::new(0, 0, 0, 0);
        }
        let ty = screen_h - self.height;
        if self.centered_task_group {
            // Win11 centered strip: Start + Search pill + TaskView + pinned icons.
            let group_w = self.start_width
                + 6
                + self.search_width
                + 6
                + 40
                + 4
                + (pinned_count as i32) * (self.pinned_slot_width + self.pinned_slot_gap);
            let x = ((screen_w - group_w) / 2).max(12);
            let y = ty + (self.height - self.start_height) / 2;
            Rect::new(x, y, self.start_width, self.start_height)
        } else {
            let y = if self.start_overflow_top > 0 {
                ty - self.start_overflow_top
            } else {
                ty + (self.height - self.start_height) / 2
            };
            Rect::new(self.start_offset_x, y, self.start_width, self.start_height)
        }
    }

    /// Returns the Show Desktop sliver rectangle at the right edge of the taskbar.
    #[allow(dead_code)]
    pub const fn show_desktop_rect(&self, screen_w: i32, screen_h: i32) -> Rect {
        if self.height <= 0 || self.show_desktop_width <= 0 {
            return Rect::new(0, 0, 0, 0);
        }
        Rect::new(
            screen_w - self.show_desktop_width,
            screen_h - self.height,
            self.show_desktop_width,
            self.height,
        )
    }

    /// Returns the notification clock rectangle immediately to the left of the Show Desktop sliver.
    #[allow(dead_code)]
    pub const fn clock_rect(&self, screen_w: i32, screen_h: i32) -> Rect {
        if self.height <= 0 || self.clock_width <= 0 {
            return Rect::new(0, 0, 0, 0);
        }
        let right = screen_w - self.show_desktop_width;
        Rect::new(right - self.clock_width, screen_h - self.height, self.clock_width, self.height)
    }
}

/// Explorer chrome layout style family.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExplorerChromeKind {
    Win31FileManager,
    Classic,
    XpLuna,
    Win7Aero,
    Win10Ribbon,
    Win11Tabs,
}

/// Exact Explorer window chrome measurements per Windows edition.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExplorerChromeMetrics {
    pub kind: ExplorerChromeKind,
    /// Titlebar (or Win11 tab strip) height in pixels.
    pub titlebar_height: i32,
    /// Classic / XP menu bar height (0 on Win7/10/11 when hidden by default).
    pub menubar_height: i32,
    /// Win10 Ribbon tab strip height (`File`, `Home`, `Share`, `View`); 23 px on Win10, 0 elsewhere.
    pub ribbon_tab_strip_height: i32,
    /// Win10 `File` blue tab width (56 px).
    pub ribbon_file_tab_width: i32,
    /// Win10 expanded Ribbon body height (92 px); 0 when collapsed.
    pub ribbon_expanded_height: i32,
    /// Win11 top tab geometry (`240x32` tab, `32x28` `+` button).
    pub tab_width: i32,
    pub tab_height: i32,
    pub tab_plus_width: i32,
    pub tab_plus_height: i32,
    /// Standard toolbar (XP 34 px) or Win7/10/11 navigation & breadcrumb bar height.
    pub nav_bar_height: i32,
    /// Back/Forward navigation button diameter/width (28 px round on Win7, 26 px XP, 28 px Win10/11).
    pub nav_button_size: i32,
    /// Address / breadcrumb inner box height (24 px XP/7/10, 32 px Win11).
    pub address_box_height: i32,
    /// Search box width (0 classic/XP, 220 px Win7, 200 px Win10, 240 px Win11).
    pub search_box_width: i32,
    /// Command bar height (0 classic/XP/Win10, 31 px Win7 Aero, 44 px Win11 WinUI 3).
    pub command_bar_height: i32,
    /// Command bar icon size (16 px) and label font size (12 px).
    pub command_bar_icon_size: i32,
    pub command_bar_font_px: f32,
    /// Left navigation / Common Tasks pane width (200 px XP, 190 px Win7, 188 px Win10, 196 px Win11).
    pub nav_pane_width: i32,
    /// Bottom Details Pane height (52 px Win7 Aero, 0 elsewhere).
    pub details_pane_height: i32,
    /// Bottom status bar height (20 px classic/XP, 0 Win7 default, 23 px Win10, 26 px Win11).
    pub statusbar_height: i32,
    /// Corner radius for address/search pills (0 classic/XP/10, 2 Win7, 4 Win11).
    pub input_corner_radius: i32,
}

impl ExplorerChromeMetrics {
    /// Windows 1.01 chrome metrics (`titlebarHeight: 20`), matching `electronWindowsBridge.ts:1103-1120`.
    #[allow(dead_code)]
    pub const fn win101() -> Self {
        let mut m = Self::for_edition(WindowsEdition::Win31);
        m.titlebar_height = 20;
        m
    }

    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win101 => Self::win101(),
            WindowsEdition::Win31 => Self {
                kind: ExplorerChromeKind::Win31FileManager,
                titlebar_height: 18,
                menubar_height: 18,
                ribbon_tab_strip_height: 0,
                ribbon_file_tab_width: 0,
                ribbon_expanded_height: 0,
                tab_width: 0,
                tab_height: 0,
                tab_plus_width: 0,
                tab_plus_height: 0,
                nav_bar_height: 24,
                nav_button_size: 20,
                address_box_height: 20,
                search_box_width: 0,
                command_bar_height: 0,
                command_bar_icon_size: 16,
                command_bar_font_px: 11.0,
                nav_pane_width: 180,
                details_pane_height: 0,
                statusbar_height: 18,
                input_corner_radius: 0,
            },
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => Self {
                kind: ExplorerChromeKind::Classic,
                titlebar_height: 18,
                menubar_height: 19,
                ribbon_tab_strip_height: 0,
                ribbon_file_tab_width: 0,
                ribbon_expanded_height: 0,
                tab_width: 0,
                tab_height: 0,
                tab_plus_width: 0,
                tab_plus_height: 0,
                nav_bar_height: 32,
                nav_button_size: 24,
                address_box_height: 22,
                search_box_width: 0,
                command_bar_height: 0,
                command_bar_icon_size: 16,
                command_bar_font_px: 11.0,
                nav_pane_width: 180,
                details_pane_height: 0,
                statusbar_height: 20,
                input_corner_radius: 0,
            },
            WindowsEdition::WinXp => Self {
                kind: ExplorerChromeKind::XpLuna,
                titlebar_height: 26,
                menubar_height: 20,
                ribbon_tab_strip_height: 0,
                ribbon_file_tab_width: 0,
                ribbon_expanded_height: 0,
                tab_width: 0,
                tab_height: 0,
                tab_plus_width: 0,
                tab_plus_height: 0,
                nav_bar_height: 34,
                nav_button_size: 26,
                address_box_height: 24,
                search_box_width: 0,
                command_bar_height: 0,
                command_bar_icon_size: 16,
                command_bar_font_px: 11.0,
                nav_pane_width: 200,
                details_pane_height: 0,
                statusbar_height: 20,
                input_corner_radius: 0,
            },
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self {
                kind: ExplorerChromeKind::Win7Aero,
                titlebar_height: 28,
                menubar_height: 0,
                ribbon_tab_strip_height: 0,
                ribbon_file_tab_width: 0,
                ribbon_expanded_height: 0,
                tab_width: 0,
                tab_height: 0,
                tab_plus_width: 0,
                tab_plus_height: 0,
                nav_bar_height: 34,
                nav_button_size: 28,
                address_box_height: 24,
                search_box_width: 220,
                command_bar_height: 31,
                command_bar_icon_size: 16,
                command_bar_font_px: 12.0,
                nav_pane_width: 190,
                details_pane_height: 52,
                statusbar_height: 0,
                input_corner_radius: 2,
            },
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => Self {
                kind: ExplorerChromeKind::Win10Ribbon,
                titlebar_height: 30,
                menubar_height: 0,
                ribbon_tab_strip_height: 23,
                ribbon_file_tab_width: 56,
                ribbon_expanded_height: 92,
                tab_width: 0,
                tab_height: 0,
                tab_plus_width: 0,
                tab_plus_height: 0,
                nav_bar_height: 34,
                nav_button_size: 26,
                address_box_height: 24,
                search_box_width: 200,
                command_bar_height: 0,
                command_bar_icon_size: 16,
                command_bar_font_px: 12.0,
                nav_pane_width: 188,
                details_pane_height: 0,
                statusbar_height: 23,
                input_corner_radius: 0,
            },
            WindowsEdition::Win11 => Self {
                kind: ExplorerChromeKind::Win11Tabs,
                titlebar_height: 40,
                menubar_height: 0,
                ribbon_tab_strip_height: 0,
                ribbon_file_tab_width: 0,
                ribbon_expanded_height: 0,
                tab_width: 240,
                tab_height: 32,
                tab_plus_width: 32,
                tab_plus_height: 28,
                nav_bar_height: 42,
                nav_button_size: 28,
                address_box_height: 32,
                search_box_width: 240,
                command_bar_height: 44,
                command_bar_icon_size: 16,
                command_bar_font_px: 12.0,
                nav_pane_width: 196,
                details_pane_height: 0,
                statusbar_height: 26,
                input_corner_radius: 4,
            },
        }
    }

    /// Returns the active Ribbon body height (`92` when expanded on Win10, `0` when collapsed).
    pub const fn active_ribbon_height(&self, ribbon_expanded: bool) -> i32 {
        if ribbon_expanded {
            self.ribbon_expanded_height
        } else {
            0
        }
    }

    /// Computes exact non-overlapping sub-rectangles for an Explorer client area.
    #[allow(dead_code)]
    pub fn layout_client(&self, client: Rect, ribbon_expanded: bool) -> ExplorerClientLayout {
        let mut y = client.y;
        let x = client.x;
        let w = client.w.max(0);

        let menubar = if self.menubar_height > 0 {
            let r = Rect::new(x, y, w, self.menubar_height);
            y += self.menubar_height;
            r
        } else {
            Rect::new(x, y, 0, 0)
        };

        let ribbon_tabs = if self.ribbon_tab_strip_height > 0 {
            let r = Rect::new(x, y, w, self.ribbon_tab_strip_height);
            y += self.ribbon_tab_strip_height;
            r
        } else {
            Rect::new(x, y, 0, 0)
        };

        let ribbon_h = self.active_ribbon_height(ribbon_expanded);
        let ribbon_body = if ribbon_h > 0 {
            let r = Rect::new(x, y, w, ribbon_h);
            y += ribbon_h;
            r
        } else {
            Rect::new(x, y, 0, 0)
        };

        let nav_bar = if self.nav_bar_height > 0 {
            let r = Rect::new(x, y, w, self.nav_bar_height);
            y += self.nav_bar_height;
            r
        } else {
            Rect::new(x, y, 0, 0)
        };

        // Classic and XP place the Address bar as a separate row below the Standard Buttons toolbar.
        let address_bar = if matches!(self.kind, ExplorerChromeKind::Classic | ExplorerChromeKind::XpLuna) {
            let r = Rect::new(x, y, w, self.address_box_height);
            y += self.address_box_height;
            r
        } else {
            Rect::new(x, y, 0, 0)
        };

        let command_bar = if self.command_bar_height > 0 {
            let r = Rect::new(x, y, w, self.command_bar_height);
            y += self.command_bar_height;
            r
        } else {
            Rect::new(x, y, 0, 0)
        };

        let bottom_h = self.details_pane_height + self.statusbar_height;
        let body_h = (client.bottom() - y - bottom_h).max(0);

        let nav_w = if w > self.nav_pane_width + 120 {
            self.nav_pane_width
        } else {
            0
        };
        let nav_pane = Rect::new(x, y, nav_w, body_h);
        let content_pane = Rect::new(x + nav_w, y, (w - nav_w).max(0), body_h);

        let details_pane = if self.details_pane_height > 0 {
            Rect::new(x, y + body_h, w, self.details_pane_height)
        } else {
            Rect::new(x, y + body_h, 0, 0)
        };

        let statusbar = if self.statusbar_height > 0 {
            Rect::new(x, client.bottom() - self.statusbar_height, w, self.statusbar_height)
        } else {
            Rect::new(x, client.bottom(), 0, 0)
        };

        ExplorerClientLayout {
            menubar,
            ribbon_tabs,
            ribbon_body,
            nav_bar,
            address_bar,
            command_bar,
            nav_pane,
            content_pane,
            details_pane,
            statusbar,
        }
    }
}

/// Partitioned Explorer client regions computed by [`ExplorerChromeMetrics::layout_client`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub struct ExplorerClientLayout {
    pub menubar: Rect,
    pub ribbon_tabs: Rect,
    pub ribbon_body: Rect,
    pub nav_bar: Rect,
    pub address_bar: Rect,
    pub command_bar: Rect,
    pub nav_pane: Rect,
    pub content_pane: Rect,
    pub details_pane: Rect,
    pub statusbar: Rect,
}

/// Specification for a single Win7 Aero or Win11 Fluent Command Bar item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub struct CommandBarButtonSpec<'a> {
    pub label: &'a str,
    pub has_icon: bool,
    pub has_dropdown_chevron: bool,
    pub is_separator: bool,
}

/// Measured, non-truncating layout placement for a Command Bar item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub struct CommandBarButtonLayout {
    pub index: usize,
    pub rect: Rect,
    pub icon_x: i32,
    pub text_x: i32,
    pub chevron_x: i32,
}

/// Result of laying out Command Bar buttons against actual measured label widths.
#[derive(Clone, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub struct CommandBarLayoutResult {
    pub placed: Vec<CommandBarButtonLayout>,
    /// Index of the first item that did not fit and was moved to the `>>` overflow chevron.
    pub overflow_start_index: Option<usize>,
    /// Bounds of the `>>` overflow button when `overflow_start_index.is_some()`.
    pub overflow_rect: Option<Rect>,
}

/// Dynamically measures and lays out Command Bar buttons so no label ever truncates.
///
/// Any item whose full width (`pad_x + icon + text + chevron + pad_x`) would exceed the
/// remaining bar width (reserving `overflow_btn_w` for `>>`) cleanly overflows into the
/// overflow chevron instead of clipping mid-word.
#[allow(dead_code)]
pub fn layout_command_bar_buttons<F>(
    bar: Rect,
    items: &[CommandBarButtonSpec<'_>],
    icon_size: i32,
    mut measure_text_px: F,
) -> CommandBarLayoutResult
where
    F: FnMut(&str) -> i32,
{
    let pad_left = 8;
    let pad_right = 8;
    let btn_pad_x = 8;
    let icon_text_gap = 5;
    let chevron_w = 10;
    let chevron_gap = 4;
    let item_gap = 2;
    let separator_w = 9;
    let overflow_btn_w = 24;
    let btn_y = bar.y + 3;
    let btn_h = (bar.h - 6).max(16);

    let mut widths: Vec<i32> = Vec::with_capacity(items.len());
    for item in items {
        if item.is_separator {
            widths.push(separator_w);
            continue;
        }
        let mut w = btn_pad_x * 2;
        if item.has_icon {
            w += icon_size;
            if !item.label.is_empty() {
                w += icon_text_gap;
            }
        }
        if !item.label.is_empty() {
            w += measure_text_px(item.label).max(0);
        }
        if item.has_dropdown_chevron {
            w += chevron_gap + chevron_w;
        }
        widths.push(w);
    }

    let mut placed = Vec::with_capacity(items.len());
    let mut cursor_x = bar.x + pad_left;
    let max_x = bar.right() - pad_right;
    let mut overflow_start_index = None;

    for (idx, (item, &w)) in items.iter().zip(widths.iter()).enumerate() {
        let has_remaining_after = idx + 1 < items.len();
        let limit_x = if has_remaining_after {
            max_x - overflow_btn_w - item_gap
        } else {
            max_x
        };

        if cursor_x + w > limit_x {
            overflow_start_index = Some(idx);
            break;
        }

        let rect = Rect::new(cursor_x, btn_y, w, btn_h);
        let mut inner_x = cursor_x + btn_pad_x;
        let icon_x = inner_x;
        if item.has_icon {
            inner_x += icon_size + if item.label.is_empty() { 0 } else { icon_text_gap };
        }
        let text_x = inner_x;
        let chevron_x = rect.right() - btn_pad_x - chevron_w;

        placed.push(CommandBarButtonLayout {
            index: idx,
            rect,
            icon_x,
            text_x,
            chevron_x,
        });
        cursor_x += w + item_gap;
    }

    let overflow_rect = overflow_start_index.map(|_| {
        Rect::new(
            (max_x - overflow_btn_w).max(bar.x + pad_left),
            btn_y,
            overflow_btn_w,
            btn_h,
        )
    });

    CommandBarLayoutResult {
        placed,
        overflow_start_index,
        overflow_rect,
    }
}

/// Start menu geometry and typography metrics per Windows edition.
#[derive(Clone, Copy, Debug, PartialEq)]
#[allow(dead_code)]
pub struct StartMenuMetrics {
    /// Nominal width and height in pixels at 96 DPI.
    pub width: i32,
    pub height: i32,
    /// Outer corner radius (0 classic/Win10, 6 XP/Win7, 8 Win11).
    pub corner_radius: i32,
    /// Inner content padding.
    pub padding: i32,
    /// Left column width (programs list or Win10 rail+list).
    pub left_col_width: i32,
    /// Right column width (XP/Win7 places list or Win10 Live Tiles).
    pub right_col_width: i32,
    /// Classic vertical side banner width (21 px on Win95/98/2000, 0 elsewhere).
    pub side_banner_width: i32,
    /// Top header bar height (54 px XP user banner, 0 elsewhere).
    pub header_height: i32,
    /// Bottom footer bar height (36 px XP, 42 px Win7, 48 px Win10 rail, 64 px Win11).
    pub footer_height: i32,
    /// User avatar diameter/side length (48 px XP/Win7, 24 px Win10, 32 px Win11).
    pub user_avatar_size: i32,
    /// Power button icon size (24 px XP, 16 px Win10/11).
    pub power_icon_size: i32,
    /// Standard list item row height.
    pub item_height: i32,
    /// Standard list item icon size.
    pub item_icon_size: i32,
    /// Primary menu font size in pixels.
    pub font_size_px: f32,
    /// Vertical gap between Start menu bottom and taskbar top (12 px Win11 floating card, 0 docked).
    pub taskbar_gap: i32,
    /// True when the Start menu floats horizontally centered above the taskbar (Win11).
    pub centered: bool,
}

#[allow(dead_code)]
impl StartMenuMetrics {
    /// Windows 1.01 has no Start menu.
    pub const fn win101() -> Self {
        Self::for_edition(WindowsEdition::Win31)
    }

    pub const fn for_edition(edition: WindowsEdition) -> Self {
        match edition {
            WindowsEdition::Win101 => Self::win101(),
            WindowsEdition::Win31 => Self {
                width: 0,
                height: 0,
                corner_radius: 0,
                padding: 0,
                left_col_width: 0,
                right_col_width: 0,
                side_banner_width: 0,
                header_height: 0,
                footer_height: 0,
                user_avatar_size: 0,
                power_icon_size: 0,
                item_height: 0,
                item_icon_size: 0,
                font_size_px: 11.0,
                taskbar_gap: 0,
                centered: false,
            },
            WindowsEdition::Win95
            | WindowsEdition::Win98
            | WindowsEdition::WinMe
            | WindowsEdition::WinNt4
            | WindowsEdition::Win2000 => Self {
                width: 204,
                height: 284,
                corner_radius: 0,
                padding: 3,
                left_col_width: 177,
                right_col_width: 0,
                side_banner_width: 21,
                header_height: 0,
                footer_height: 0,
                user_avatar_size: 0,
                power_icon_size: 24,
                item_height: 32,
                item_icon_size: 24,
                font_size_px: 11.0,
                taskbar_gap: 0,
                centered: false,
            },
            WindowsEdition::WinXp => Self {
                width: 380,
                height: 478,
                corner_radius: 6,
                padding: 6,
                left_col_width: 190,
                right_col_width: 190,
                side_banner_width: 0,
                header_height: 54,
                footer_height: 36,
                user_avatar_size: 48,
                power_icon_size: 24,
                item_height: 36,
                item_icon_size: 32,
                font_size_px: 11.0,
                taskbar_gap: 0,
                centered: false,
            },
            WindowsEdition::WinVista | WindowsEdition::Win7 => Self {
                width: 406,
                height: 518,
                corner_radius: 6,
                padding: 8,
                left_col_width: 252,
                right_col_width: 154,
                side_banner_width: 0,
                header_height: 0,
                footer_height: 42,
                user_avatar_size: 48,
                power_icon_size: 16,
                item_height: 36,
                item_icon_size: 32,
                font_size_px: 12.0,
                taskbar_gap: 0,
                centered: false,
            },
            WindowsEdition::Win8 | WindowsEdition::Win81 | WindowsEdition::Win10 => Self {
                width: 640,
                height: 520,
                corner_radius: 0,
                padding: 12,
                left_col_width: 292,
                right_col_width: 336,
                side_banner_width: 0,
                header_height: 0,
                footer_height: 48,
                user_avatar_size: 24,
                power_icon_size: 16,
                item_height: 36,
                item_icon_size: 24,
                font_size_px: 12.0,
                taskbar_gap: 0,
                centered: false,
            },
            WindowsEdition::Win11 => Self {
                width: 640,
                height: 680,
                corner_radius: 8,
                padding: 24,
                left_col_width: 592,
                right_col_width: 0,
                side_banner_width: 0,
                header_height: 56,
                footer_height: 64,
                user_avatar_size: 32,
                power_icon_size: 16,
                item_height: 44,
                item_icon_size: 32,
                font_size_px: 12.0,
                taskbar_gap: 12,
                centered: true,
            },
        }
    }

    /// Computes clamped Start menu bounds that always fit above the taskbar and inside the viewport.
    pub fn compute_bounds(&self, screen_w: i32, screen_h: i32, taskbar_h: i32) -> Rect {
        if self.width <= 0 || self.height <= 0 {
            return Rect::new(0, 0, 0, 0);
        }
        let max_w = (screen_w - 16).max(160);
        let max_h = (screen_h - taskbar_h - self.taskbar_gap - 12).max(160);
        let w = self.width.min(max_w);
        let h = self.height.min(max_h);
        let x = if self.centered {
            ((screen_w - w) / 2).max(8)
        } else {
            0
        };
        let y = (screen_h - taskbar_h - self.taskbar_gap - h).max(8);
        Rect::new(x, y, w, h)
    }
}

/// Vector chrome icons rasterized with anti-aliased signed-distance fields (zero ASCII fallbacks).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub enum UiGlyph {
    BackArrow,
    ForwardArrow,
    UpArrow,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    SearchMagnifier,
    Minimize,
    Maximize,
    Restore,
    Close,
    Plus,
    Refresh,
    Power,
    Lock,
    SettingsGear,
    ActionCenter,
    Wifi,
    Speaker,
    Checkmark,
}

#[inline]
fn dist_point_to_segment(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let abx = bx - ax;
    let aby = by - ay;
    let apx = px - ax;
    let apy = py - ay;
    let len_sq = abx * abx + aby * aby;
    if len_sq <= 1e-6 {
        return (apx * apx + apy * apy).sqrt();
    }
    let t = ((apx * abx + apy * aby) / len_sq).clamp(0.0, 1.0);
    let dx = px - (ax + abx * t);
    let dy = py - (ay + aby * t);
    (dx * dx + dy * dy).sqrt()
}

#[inline]
fn dist_point_to_box(px: f32, py: f32, cx: f32, cy: f32, hx: f32, hy: f32) -> f32 {
    let dx = (px - cx).abs() - hx;
    let dy = (py - cy).abs() - hy;
    let outside = (dx.max(0.0) * dx.max(0.0) + dy.max(0.0) * dy.max(0.0)).sqrt();
    let inside = dx.max(dy).min(0.0);
    outside + inside
}

#[inline]
fn dist_point_to_arc(
    px: f32,
    py: f32,
    cx: f32,
    cy: f32,
    radius: f32,
    start_rad: f32,
    end_rad: f32,
) -> f32 {
    let dx = px - cx;
    let dy = py - cy;
    let mut ang = dy.atan2(dx);
    let tau = std::f32::consts::TAU;
    while ang < start_rad {
        ang += tau;
    }
    while ang > start_rad + tau {
        ang -= tau;
    }
    if ang <= end_rad {
        ((dx * dx + dy * dy).sqrt() - radius).abs()
    } else {
        let ax = cx + radius * start_rad.cos();
        let ay = cy + radius * start_rad.sin();
        let bx = cx + radius * end_rad.cos();
        let by = cy + radius * end_rad.sin();
        let d0 = ((px - ax) * (px - ax) + (py - ay) * (py - ay)).sqrt();
        let d1 = ((px - bx) * (px - bx) + (py - by) * (py - by)).sqrt();
        d0.min(d1)
    }
}

/// Evaluates the signed distance (in pixels, negative = inside) for `glyph` inside a
/// `size x size` local coordinate box where `(px, py)` is in `[0.0, size]`.
fn glyph_sdf(glyph: UiGlyph, px: f32, py: f32, size: f32, stroke: f32) -> f32 {
    let half_stroke = (stroke * 0.5).max(0.55);
    let s = size;
    let cx = s * 0.5;
    let cy = s * 0.5;

    match glyph {
        UiGlyph::BackArrow => {
            let x0 = s * 0.20;
            let x1 = s * 0.80;
            let hx = s * 0.46;
            let hy = s * 0.24;
            let d1 = dist_point_to_segment(px, py, x0, cy, x1, cy);
            let d2 = dist_point_to_segment(px, py, x0, cy, hx, cy - hy);
            let d3 = dist_point_to_segment(px, py, x0, cy, hx, cy + hy);
            d1.min(d2).min(d3) - half_stroke
        }
        UiGlyph::ForwardArrow => {
            let x0 = s * 0.20;
            let x1 = s * 0.80;
            let hx = s * 0.54;
            let hy = s * 0.24;
            let d1 = dist_point_to_segment(px, py, x0, cy, x1, cy);
            let d2 = dist_point_to_segment(px, py, x1, cy, hx, cy - hy);
            let d3 = dist_point_to_segment(px, py, x1, cy, hx, cy + hy);
            d1.min(d2).min(d3) - half_stroke
        }
        UiGlyph::UpArrow => {
            let y0 = s * 0.20;
            let y1 = s * 0.80;
            let hx = s * 0.24;
            let hy = s * 0.46;
            let d1 = dist_point_to_segment(px, py, cx, y0, cx, y1);
            let d2 = dist_point_to_segment(px, py, cx, y0, cx - hx, hy);
            let d3 = dist_point_to_segment(px, py, cx, y0, cx + hx, hy);
            d1.min(d2).min(d3) - half_stroke
        }
        UiGlyph::ChevronDown => {
            let d1 = dist_point_to_segment(px, py, s * 0.22, s * 0.36, cx, s * 0.66);
            let d2 = dist_point_to_segment(px, py, cx, s * 0.66, s * 0.78, s * 0.36);
            d1.min(d2) - half_stroke
        }
        UiGlyph::ChevronUp => {
            let d1 = dist_point_to_segment(px, py, s * 0.22, s * 0.64, cx, s * 0.34);
            let d2 = dist_point_to_segment(px, py, cx, s * 0.34, s * 0.78, s * 0.64);
            d1.min(d2) - half_stroke
        }
        UiGlyph::ChevronLeft => {
            let d1 = dist_point_to_segment(px, py, s * 0.64, s * 0.22, s * 0.34, cy);
            let d2 = dist_point_to_segment(px, py, s * 0.34, cy, s * 0.64, s * 0.78);
            d1.min(d2) - half_stroke
        }
        UiGlyph::ChevronRight => {
            let d1 = dist_point_to_segment(px, py, s * 0.36, s * 0.22, s * 0.66, cy);
            let d2 = dist_point_to_segment(px, py, s * 0.66, cy, s * 0.36, s * 0.78);
            d1.min(d2) - half_stroke
        }
        UiGlyph::SearchMagnifier => {
            let lx = s * 0.43;
            let ly = s * 0.43;
            let r = s * 0.24;
            let ring = (((px - lx) * (px - lx) + (py - ly) * (py - ly)).sqrt() - r).abs();
            let h0 = lx + r * 0.707;
            let h1 = ly + r * 0.707;
            let handle = dist_point_to_segment(px, py, h0, h1, s * 0.82, s * 0.82);
            ring.min(handle) - half_stroke
        }
        UiGlyph::Minimize => {
            dist_point_to_segment(px, py, s * 0.18, cy, s * 0.82, cy) - half_stroke
        }
        UiGlyph::Maximize => {
            dist_point_to_box(px, py, cx, cy, s * 0.31, s * 0.31).abs() - half_stroke
        }
        UiGlyph::Restore => {
            let front = dist_point_to_box(px, py, s * 0.43, s * 0.57, s * 0.24, s * 0.24).abs();
            let back_top = dist_point_to_segment(px, py, s * 0.33, s * 0.20, s * 0.80, s * 0.20);
            let back_right = dist_point_to_segment(px, py, s * 0.80, s * 0.20, s * 0.80, s * 0.67);
            let back_left = dist_point_to_segment(px, py, s * 0.33, s * 0.20, s * 0.33, s * 0.33);
            let back_bot = dist_point_to_segment(px, py, s * 0.67, s * 0.67, s * 0.80, s * 0.67);
            front.min(back_top).min(back_right).min(back_left).min(back_bot) - half_stroke
        }
        UiGlyph::Close => {
            let m0 = s * 0.20;
            let m1 = s * 0.80;
            let d1 = dist_point_to_segment(px, py, m0, m0, m1, m1);
            let d2 = dist_point_to_segment(px, py, m1, m0, m0, m1);
            d1.min(d2) - half_stroke
        }
        UiGlyph::Plus => {
            let m0 = s * 0.20;
            let m1 = s * 0.80;
            let d1 = dist_point_to_segment(px, py, m0, cy, m1, cy);
            let d2 = dist_point_to_segment(px, py, cx, m0, cx, m1);
            d1.min(d2) - half_stroke
        }
        UiGlyph::Refresh => {
            let r = s * 0.30;
            let arc = dist_point_to_arc(px, py, cx, cy, r, -0.35, 4.35);
            let ax = cx + r * (-0.35_f32).cos();
            let ay = cy + r * (-0.35_f32).sin();
            let h1 = dist_point_to_segment(px, py, ax, ay, ax - s * 0.14, ay - s * 0.04);
            let h2 = dist_point_to_segment(px, py, ax, ay, ax + s * 0.02, ay - s * 0.16);
            arc.min(h1).min(h2) - half_stroke
        }
        UiGlyph::Power => {
            // IEC 5009 standby symbol: broken ring opening at top (-90 deg) + vertical stem.
            let r = s * 0.31;
            let top_gap = 0.58_f32;
            let start = -std::f32::consts::FRAC_PI_2 + top_gap;
            let end = start + std::f32::consts::TAU - top_gap * 2.0;
            let arc = dist_point_to_arc(px, py, cx, cy + s * 0.03, r, start, end);
            let stem = dist_point_to_segment(px, py, cx, s * 0.14, cx, cy);
            arc.min(stem) - half_stroke
        }
        UiGlyph::Lock => {
            let body = dist_point_to_box(px, py, cx, s * 0.65, s * 0.24, s * 0.18).abs();
            let shackle = dist_point_to_arc(
                px,
                py,
                cx,
                s * 0.42,
                s * 0.16,
                std::f32::consts::PI,
                std::f32::consts::TAU,
            );
            let leg_l = dist_point_to_segment(px, py, cx - s * 0.16, s * 0.42, cx - s * 0.16, s * 0.47);
            let leg_r = dist_point_to_segment(px, py, cx + s * 0.16, s * 0.42, cx + s * 0.16, s * 0.47);
            body.min(shackle).min(leg_l).min(leg_r) - half_stroke
        }
        UiGlyph::SettingsGear => {
            let dx = px - cx;
            let dy = py - cy;
            let r = (dx * dx + dy * dy).sqrt();
            let ang = dy.atan2(dx);
            // 8-tooth sinusoidal outer radius + inner hub circle.
            let tooth_r = s * 0.31 + s * 0.055 * (8.0 * ang).cos();
            let outer_ring = (r - tooth_r).abs();
            let inner_hole = (r - s * 0.13).abs();
            outer_ring.min(inner_hole) - half_stroke
        }
        UiGlyph::ActionCenter => {
            let box_d = dist_point_to_box(px, py, cx, s * 0.44, s * 0.32, s * 0.22).abs();
            let tail1 = dist_point_to_segment(px, py, s * 0.36, s * 0.66, s * 0.26, s * 0.82);
            let tail2 = dist_point_to_segment(px, py, s * 0.26, s * 0.82, s * 0.52, s * 0.66);
            let line1 = dist_point_to_segment(px, py, s * 0.32, s * 0.38, s * 0.68, s * 0.38);
            let line2 = dist_point_to_segment(px, py, s * 0.32, s * 0.50, s * 0.58, s * 0.50);
            box_d.min(tail1).min(tail2).min(line1).min(line2) - half_stroke
        }
        UiGlyph::Wifi => {
            let ox = cx;
            let oy = s * 0.78;
            let start = -2.35_f32;
            let end = -0.79_f32;
            let a1 = dist_point_to_arc(px, py, ox, oy, s * 0.20, start, end) - half_stroke;
            let a2 = dist_point_to_arc(px, py, ox, oy, s * 0.38, start, end) - half_stroke;
            let a3 = dist_point_to_arc(px, py, ox, oy, s * 0.56, start, end) - half_stroke;
            let dot = ((px - ox) * (px - ox) + (py - oy) * (py - oy)).sqrt() - (s * 0.075).max(1.0);
            a1.min(a2).min(a3).min(dot)
        }
        UiGlyph::Speaker => {
            // Speaker box + trapezoid cone on left + 2 sound wave arcs on right.
            let back = dist_point_to_box(px, py, s * 0.24, cy, s * 0.09, s * 0.13);
            let cone_top = dist_point_to_segment(px, py, s * 0.33, s * 0.37, s * 0.52, s * 0.22);
            let cone_bot = dist_point_to_segment(px, py, s * 0.33, s * 0.63, s * 0.52, s * 0.78);
            let cone_front = dist_point_to_segment(px, py, s * 0.52, s * 0.22, s * 0.52, s * 0.78);
            let arc1 = dist_point_to_arc(px, py, s * 0.52, cy, s * 0.17, -0.75, 0.75);
            let arc2 = dist_point_to_arc(px, py, s * 0.52, cy, s * 0.31, -0.82, 0.82);
            let strokes = cone_top.min(cone_bot).min(cone_front).min(arc1).min(arc2) - half_stroke;
            back.min(strokes)
        }
        UiGlyph::Checkmark => {
            let d1 = dist_point_to_segment(px, py, s * 0.18, s * 0.52, s * 0.40, s * 0.74);
            let d2 = dist_point_to_segment(px, py, s * 0.40, s * 0.74, s * 0.82, s * 0.26);
            d1.min(d2) - half_stroke
        }
    }
}

/// Rasterizes a crisp anti-aliased vector UI glyph into `surf` inside `(x, y, size, size)`.
pub fn draw_ui_glyph(
    surf: &mut Surface,
    glyph: UiGlyph,
    x: i32,
    y: i32,
    size: i32,
    stroke_px: f32,
    color: Rgba8,
) {
    if size <= 0 || color.a == 0 {
        return;
    }
    let s = size as f32;
    let stroke = stroke_px.clamp(1.0, (s * 0.25).max(1.0));

    for ly in 0..size {
        let py = y + ly;
        if py < 0 || py >= surf.height as i32 {
            continue;
        }
        let fy = ly as f32 + 0.5;
        for lx in 0..size {
            let px = x + lx;
            if px < 0 || px >= surf.width as i32 {
                continue;
            }
            let fx = lx as f32 + 0.5;
            let d = glyph_sdf(glyph, fx, fy, s, stroke);
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov > 0.002 {
                let a = ((cov * color.a as f32) + 0.5).clamp(0.0, 255.0) as u8;
                if a > 0 {
                    surf.blend_pixel(px, py, Rgba8::new(color.r, color.g, color.b, a));
                }
            }
        }
    }
}

/// Convenience helper: centers `glyph` of `glyph_size` inside `container`.
pub fn draw_ui_glyph_centered(
    surf: &mut Surface,
    glyph: UiGlyph,
    container: Rect,
    glyph_size: i32,
    stroke_px: f32,
    color: Rgba8,
) {
    let gx = container.x + (container.w - glyph_size) / 2;
    let gy = container.y + (container.h - glyph_size) / 2;
    draw_ui_glyph(surf, glyph, gx, gy, glyph_size, stroke_px, color);
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL_EDITIONS: [WindowsEdition; 13] = [
        WindowsEdition::Win31,
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2000,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win8,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    #[test]
    fn desktop_icon_metrics_match_ground_truth() {
        let xp = DesktopIconMetrics::for_edition(WindowsEdition::WinXp);
        assert_eq!((xp.icon_size, xp.cell_width, xp.cell_height), (32, 75, 75));
        assert_eq!(xp.icon_to_label_gap, 4);
        assert_eq!(xp.font_family, "Tahoma");
        assert_eq!(xp.font_size_px, 11.0);
        assert!(xp.shadow.enabled);
        assert!(xp.shadow.shadow_color.a < 220, "DrawShadowText must stay soft, never opaque");

        let w7 = DesktopIconMetrics::for_edition(WindowsEdition::Win7);
        assert_eq!((w7.icon_size, w7.cell_width, w7.cell_height), (48, 74, 94));
        assert_eq!(w7.font_family, "Segoe UI");
        assert_eq!(w7.font_size_px, 12.0);
        assert_eq!((w7.shadow.primary_offset_x, w7.shadow.primary_offset_y), (0, 1));
        assert_eq!((w7.shadow.secondary_offset_x, w7.shadow.secondary_offset_y), (1, 1));

        let w10 = DesktopIconMetrics::for_edition(WindowsEdition::Win10);
        assert_eq!((w10.icon_size, w10.cell_width, w10.cell_height), (48, 74, 94));
        assert_eq!(w10.font_family, "Segoe UI");

        let w11 = DesktopIconMetrics::for_edition(WindowsEdition::Win11);
        assert_eq!((w11.icon_size, w11.cell_width, w11.cell_height), (48, 76, 96));
        assert_eq!(w11.font_size_px, 12.0);

        let w95 = DesktopIconMetrics::for_edition(WindowsEdition::Win95);
        assert!(!w95.shadow.enabled);
        assert!(w95.opaque_label_bg.is_some());
    }

    #[test]
    fn draw_shadow_text_5x5_gaussian_kernel_sums_to_256_and_softens() {
        let sum: u32 = DRAW_SHADOW_KERNEL_5X5
            .iter()
            .flat_map(|row| row.iter())
            .map(|&v| v as u32)
            .sum();
        assert_eq!(sum, DRAW_SHADOW_KERNEL_5X5_SUM);
        assert_eq!(sum, 256);

        let sum3: u32 = DRAW_SHADOW_KERNEL_3X3
            .iter()
            .flat_map(|row| row.iter())
            .map(|&v| v as u32)
            .sum();
        assert_eq!(sum3, DRAW_SHADOW_KERNEL_3X3_SUM);

        // Single solid pixel produces a smooth 5x5 soft falloff halo, never opaque 255.
        let params = DesktopIconMetrics::for_edition(WindowsEdition::Win7).shadow;
        let (mask, w, h, pad_x, pad_y) = params.convolve_mask(&[255u8], 1, 1);
        assert_eq!((w, h, pad_x, pad_y), (5, 5, 2, 2));
        let center = mask[2 * 5 + 2];
        let edge = mask[2 * 5 + 1];
        let corner = mask[0];
        assert!(center > edge && edge > corner && corner > 0);
        assert!(center < 200, "soft Gaussian halo must not saturate to opaque black");

        // Blitting onto a white surface produces both dark shadow halo and white foreground.
        let mut surf = Surface::new(32, 32, Rgba8::new(200, 210, 220, 255));
        let glyph = vec![255u8; 4 * 4];
        params.blit_glyph_with_shadow(
            &mut surf,
            10,
            10,
            &glyph,
            4,
            4,
            Rgba8::new(255, 255, 255, 255),
            32,
        );
        // Foreground pixel is pure white.
        assert_eq!(surf.get_pixel(11, 11), Rgba8::new(255, 255, 255, 255));
        // Shadow pixel directly below glyph is darkened relative to background.
        let under = surf.get_pixel(11, 14);
        assert!(under.r < 200 && under.g < 210 && under.b < 220);
    }

    #[test]
    fn taskbar_metrics_match_all_editions() {
        let xp = TaskbarMetrics::for_edition(WindowsEdition::WinXp);
        assert_eq!(xp.height, 30);
        assert_eq!(xp.top_border.thickness, 2);
        assert_eq!(xp.top_border.outer, Rgba8::new(0x31, 0x68, 0xD5, 255));
        assert_eq!(xp.top_border.inner, Rgba8::new(0x49, 0x93, 0xE6, 255));

        let w7 = TaskbarMetrics::for_edition(WindowsEdition::Win7);
        assert_eq!(w7.height, 40);
        assert_eq!(w7.pinned_slot_width, 60);
        assert_eq!(w7.show_desktop_width, 15);
        assert_eq!(w7.top_border.thickness, 2);

        let w10 = TaskbarMetrics::for_edition(WindowsEdition::Win10);
        assert_eq!(w10.height, 40);
        assert_eq!(w10.pinned_slot_width, 48);
        assert_eq!(w10.show_desktop_width, 5);
        assert_eq!(w10.top_border.outer.a, 15);

        let w11 = TaskbarMetrics::for_edition(WindowsEdition::Win11);
        assert_eq!(w11.height, 48);
        assert_eq!(w11.pinned_slot_width, 44);
        assert_eq!(w11.tray_icon_slot_width, 28);
        assert_eq!(w11.show_desktop_width, 5);
        assert!(w11.centered_task_group);

        for ed in ALL_EDITIONS {
            let tm = TaskbarMetrics::for_edition(ed);
            let sr = tm.start_button_rect(1024, 768, 4);
            if ed == WindowsEdition::Win31 {
                assert_eq!(tm.height, 0);
                assert_eq!(sr.w, 0);
            } else {
                assert!(sr.w > 0 && sr.h > 0);
                assert!(sr.x >= 0 && sr.right() <= 1024);
            }
        }
    }

    #[test]
    fn explorer_chrome_metrics_and_win10_ribbon_collapse() {
        let xp = ExplorerChromeMetrics::for_edition(WindowsEdition::WinXp);
        assert_eq!(
            (xp.titlebar_height, xp.menubar_height, xp.nav_bar_height, xp.address_box_height, xp.nav_pane_width, xp.statusbar_height),
            (26, 20, 34, 24, 200, 20)
        );

        let w7 = ExplorerChromeMetrics::for_edition(WindowsEdition::Win7);
        assert_eq!(
            (w7.titlebar_height, w7.nav_bar_height, w7.command_bar_height, w7.nav_pane_width, w7.details_pane_height),
            (28, 34, 31, 190, 52)
        );

        let w10 = ExplorerChromeMetrics::for_edition(WindowsEdition::Win10);
        assert_eq!(
            (w10.titlebar_height, w10.ribbon_tab_strip_height, w10.ribbon_file_tab_width, w10.ribbon_expanded_height, w10.nav_bar_height, w10.nav_pane_width, w10.statusbar_height),
            (30, 23, 56, 92, 34, 188, 23)
        );
        let client = Rect::new(0, 30, 800, 540);
        let collapsed = w10.layout_client(client, false);
        let expanded = w10.layout_client(client, true);
        assert_eq!(collapsed.ribbon_body.h, 0);
        assert_eq!(expanded.ribbon_body.h, 92);
        assert_eq!(expanded.content_pane.h + 92, collapsed.content_pane.h);

        let w11 = ExplorerChromeMetrics::for_edition(WindowsEdition::Win11);
        assert_eq!(
            (w11.titlebar_height, w11.tab_width, w11.tab_height, w11.nav_bar_height, w11.command_bar_height, w11.nav_pane_width, w11.statusbar_height),
            (40, 240, 32, 42, 44, 196, 26)
        );
    }

    #[test]
    fn command_bar_dynamic_layout_never_truncates() {
        let items = [
            CommandBarButtonSpec { label: "Organize", has_icon: false, has_dropdown_chevron: true, is_separator: false },
            CommandBarButtonSpec { label: "Include in library", has_icon: false, has_dropdown_chevron: true, is_separator: false },
            CommandBarButtonSpec { label: "Share with", has_icon: false, has_dropdown_chevron: true, is_separator: false },
            CommandBarButtonSpec { label: "Burn", has_icon: false, has_dropdown_chevron: false, is_separator: false },
            CommandBarButtonSpec { label: "New folder", has_icon: false, has_dropdown_chevron: false, is_separator: false },
        ];
        // Wide bar fits all 5 items with zero overflow.
        let wide = layout_command_bar_buttons(Rect::new(0, 0, 720, 31), &items, 16, |s| (s.len() as i32) * 7);
        assert_eq!(wide.placed.len(), 5);
        assert!(wide.overflow_start_index.is_none());
        for w in &wide.placed {
            assert!(w.rect.right() <= 712);
        }

        // Narrow bar cleanly moves trailing buttons into `>>` without truncating any placed button.
        let narrow = layout_command_bar_buttons(Rect::new(0, 0, 280, 31), &items, 16, |s| (s.len() as i32) * 7);
        assert!(narrow.placed.len() < 5);
        assert!(narrow.overflow_start_index.is_some());
        let ov = narrow.overflow_rect.expect("overflow chevron rect");
        assert!(ov.right() <= 272);
        for p in &narrow.placed {
            assert!(p.rect.right() <= ov.x);
        }
    }

    #[test]
    fn start_menu_clamps_cleanly_within_viewport() {
        for ed in ALL_EDITIONS {
            let sm = StartMenuMetrics::for_edition(ed);
            let tb = TaskbarMetrics::for_edition(ed);
            let r = sm.compute_bounds(1024, 768, tb.height);
            if ed == WindowsEdition::Win31 {
                assert_eq!(r.w, 0);
            } else {
                assert!(r.x >= 0 && r.y >= 8);
                assert!(r.right() <= 1024);
                assert!(r.bottom() <= 768 - tb.height);
            }
        }
    }

    #[test]
    fn all_ui_glyphs_rasterize_antialiased_pixels() {
        let glyphs = [
            UiGlyph::BackArrow,
            UiGlyph::ForwardArrow,
            UiGlyph::UpArrow,
            UiGlyph::ChevronDown,
            UiGlyph::ChevronRight,
            UiGlyph::ChevronUp,
            UiGlyph::SearchMagnifier,
            UiGlyph::Minimize,
            UiGlyph::Maximize,
            UiGlyph::Restore,
            UiGlyph::Close,
            UiGlyph::Plus,
            UiGlyph::Refresh,
            UiGlyph::Power,
            UiGlyph::Lock,
            UiGlyph::SettingsGear,
            UiGlyph::ActionCenter,
            UiGlyph::Wifi,
            UiGlyph::Speaker,
            UiGlyph::Checkmark,
        ];

        for glyph in glyphs {
            let mut surf = Surface::new(24, 24, Rgba8::new(0, 0, 0, 0));
            draw_ui_glyph_centered(
                &mut surf,
                glyph,
                Rect::new(0, 0, 24, 24),
                16,
                1.5,
                Rgba8::new(255, 255, 255, 255),
            );
            let non_zero = surf
                .pixels
                .chunks_exact(4)
                .filter(|px| px[3] > 0)
                .count();
            assert!(
                non_zero >= 8,
                "glyph {:?} rasterized too few pixels ({})",
                glyph,
                non_zero
            );
        }
    }

    #[test]
    fn scrollbar_era_metrics_and_dpi_scaling() {
        let classic_editions = [
            WindowsEdition::Win31,
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinMe,
            WindowsEdition::WinNt4,
            WindowsEdition::Win2000,
        ];
        for ed in classic_editions {
            let m = SystemNonClientMetrics::for_edition(ed);
            assert_eq!((m.scroll_width, m.scroll_height), (16, 16));
            assert_eq!(m.scroll_width_for_dpi(96), 16);
            assert_eq!(m.scroll_width_for_dpi(120), 20);
            assert_eq!(m.scroll_width_for_dpi(144), 24);
            assert_eq!(m.scroll_width_for_dpi(192), 32);
        }

        let modern_editions = [
            WindowsEdition::WinXp,
            WindowsEdition::WinVista,
            WindowsEdition::Win7,
            WindowsEdition::Win8,
            WindowsEdition::Win81,
            WindowsEdition::Win10,
            WindowsEdition::Win11,
        ];
        for ed in modern_editions {
            let m = SystemNonClientMetrics::for_edition(ed);
            assert_eq!((m.scroll_width, m.scroll_height), (17, 17));
            assert_eq!(m.scroll_width_for_dpi(96), 17);
            assert_eq!(m.scroll_width_for_dpi(120), 21);
            assert_eq!(m.scroll_width_for_dpi(144), 26);
            assert_eq!(m.scroll_width_for_dpi(192), 34);
        }
    }

    #[test]
    fn dlu_to_pixel_scaling_at_96_120_144_192_dpi() {
        // 50x14 DLU = standard Win32 pushbutton (75x23 px at 96 DPI).
        assert_eq!(dlu_to_px(50, 14, 96), (75, 23));
        assert_eq!(dlu_to_px(50, 14, 120), (94, 28));
        assert_eq!(dlu_to_px(50, 14, 144), (113, 34));
        assert_eq!(dlu_to_px(50, 14, 192), (150, 46));

        // 227x85 DLU (IDD_RUN) scales monotonically across DPI tiers.
        let (w96, h96) = dlu_to_px(227, 85, 96);
        let (w120, h120) = dlu_to_px(227, 85, 120);
        let (w144, h144) = dlu_to_px(227, 85, 144);
        let (w192, h192) = dlu_to_px(227, 85, 192);
        assert!(w96 < w120 && w120 < w144 && w144 < w192);
        assert!(h96 < h120 && h120 < h144 && h144 < h192);
    }

    #[test]
    fn common_dialog_button_alignment_across_dpis() {
        for dpi in [96u32, 120, 144, 192] {
            let bm = CommonDialogButtonMetrics::for_dpi(dpi);
            let dlg_w = scale_px_for_dpi(400, dpi);
            let dlg_h = scale_px_for_dpi(260, dpi);
            let row = bm.layout_row_right_aligned(dlg_w, dlg_h, 3);
            assert_eq!(row.len(), 3);

            // OK, Cancel, Apply share exact Y coordinate and height with uniform spacing.
            for b in &row {
                assert_eq!(b.y, row[0].y);
                assert_eq!(b.w, bm.button_width);
                assert_eq!(b.h, bm.button_height);
                assert!(b.x >= bm.right_margin);
                assert!(b.right() <= dlg_w - bm.right_margin);
                assert!(b.bottom() <= dlg_h - bm.bottom_margin);
            }
            assert_eq!(row[1].x - row[0].right(), bm.button_gap);
            assert_eq!(row[2].x - row[1].right(), bm.button_gap);
            assert_eq!(row[2].right(), dlg_w - bm.right_margin);
        }
    }
}
