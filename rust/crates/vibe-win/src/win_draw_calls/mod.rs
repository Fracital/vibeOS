#![forbid(unsafe_code)]

//! Wave 216: Unified Windows GDI + UxTheme Draw-Call IR, Recorder, and NT 5.1
//! `uxtheme` `CImageFile::DrawBackground` Nine-Slice Executor.
//!
//! Built `#![no_std]`-compatible (`core` + `alloc` only, zero `std::` imports)
//! and `#![forbid(unsafe_code)]`.
//!
//! Submodules:
//! - [`call_stream`]: `WinDrawCall`, `ThemeClass`, `WinDrawList` recorder, and
//!   `DrawCallStats` telemetry.
//! - [`uxtheme_nineslice`]: NT 5.1 `CImageFile::DrawBackground` / `DrawNineGrid2`
//!   nine-slice engine (`SizingMargins`, `SizingType`, `ImageLayout`,
//!   `NineSliceSprite`, `draw_nine_slice`).
//! - [`executor`]: `ThemeSpriteProvider` trait, `MapThemeProvider`, and
//!   `WinDrawExecutor` RGBA32 rasterizer.

extern crate alloc;

pub mod call_stream;
pub mod executor;
pub mod uxtheme_nineslice;

pub use call_stream::{
    BDR_RAISEDINNER, BDR_RAISEDOUTER, BDR_SUNKENINNER, BDR_SUNKENOUTER, BF_BOTTOM, BF_FLAT,
    BF_LEFT, BF_MIDDLE, BF_MONO, BF_RECT, BF_RIGHT, BF_SOFT, BF_TOP, BitmapData, BlendOp,
    DFC_BUTTON, DFC_CAPTION, DFC_MENU, DFC_POPUPMENU, DFC_SCROLL, DFCS_BUTTONCHECK,
    DFCS_BUTTONPUSH, DFCS_BUTTONRADIO, DFCS_CAPTIONCLOSE, DFCS_CAPTIONHELP, DFCS_CAPTIONMAX,
    DFCS_CAPTIONMIN, DFCS_CAPTIONRESTORE, DFCS_CHECKED, DFCS_FLAT, DFCS_HOT, DFCS_INACTIVE,
    DFCS_MONO, DFCS_PUSHED, DFCS_SCROLLDOWN, DFCS_SCROLLLEFT, DFCS_SCROLLRIGHT, DFCS_SCROLLUP,
    DT_BOTTOM, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX, DT_RIGHT, DT_SINGLELINE, DT_TOP,
    DT_VCENTER, DrawCallStats, EDGE_BUMP, EDGE_ETCHED, EDGE_RAISED, EDGE_SUNKEN, GradientDirection,
    ROP_BLACKNESS, ROP_DSTINVERT, ROP_NOTSRCCOPY, ROP_SRCAND, ROP_SRCCOPY, ROP_SRCINVERT,
    ROP_SRCPAINT, ROP_WHITENESS, Rect, Rgba, TRANSPARENT_MAGENTA, TextStyle, ThemeClass,
    WinDrawCall, WinDrawList,
};
pub use executor::{
    ExecutionReport, MapThemeProvider, NullThemeProvider, SysPalette, ThemeSpriteProvider,
    WinDrawExecutor,
};
pub use uxtheme_nineslice::{
    AlphaMode, HAlign, ImageLayout, NineSliceSprite, SizingMargins, SizingType, VAlign,
    draw_nine_slice, draw_nine_slice_state_id,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;
    use alloc::vec::Vec;

    fn read_px(fb: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * w + x) * 4) as usize;
        [fb[idx], fb[idx + 1], fb[idx + 2], fb[idx + 3]]
    }

    fn make_labeled_9slice_frame(
        tl: [u8; 4],
        tr: [u8; 4],
        bl: [u8; 4],
        br: [u8; 4],
        top: [u8; 4],
        bottom: [u8; 4],
        left: [u8; 4],
        right: [u8; 4],
        center: [u8; 4],
    ) -> Vec<u8> {
        // 6x6 frame with 2px margins on all sides (2x2 corners, 2x2 center).
        let mut px = Vec::with_capacity(6 * 6 * 4);
        for y in 0..6 {
            for x in 0..6 {
                let c = match (x < 2, x >= 4, y < 2, y >= 4) {
                    (true, _, true, _) => tl,
                    (_, true, true, _) => tr,
                    (true, _, _, true) => bl,
                    (_, true, _, true) => br,
                    (false, false, true, false) => top,
                    (false, false, false, true) => bottom,
                    (true, false, false, false) => left,
                    (false, true, false, false) => right,
                    _ => center,
                };
                px.extend_from_slice(&c);
            }
        }
        px
    }

    #[test]
    fn nine_slice_preserves_corners_1_to_1_while_stretching_edges_and_center() {
        let tl = [255, 0, 0, 255];
        let tr = [0, 255, 0, 255];
        let bl = [0, 0, 255, 255];
        let br = [255, 255, 0, 255];
        let top = [255, 128, 0, 255];
        let bottom = [128, 0, 255, 255];
        let left = [0, 255, 255, 255];
        let right = [255, 0, 128, 255];
        let center = [64, 64, 64, 255];

        let pixels = make_labeled_9slice_frame(tl, tr, bl, br, top, bottom, left, right, center);
        let sprite = NineSliceSprite::new(6, 6, pixels, SizingMargins::uniform(2))
            .with_sizing_type(SizingType::Stretch);

        let fb_w = 24u32;
        let fb_h = 20u32;
        let mut fb = vec![0u8; (fb_w * fb_h * 4) as usize];
        draw_nine_slice(
            &mut fb,
            fb_w,
            fb_h,
            &sprite,
            0,
            Rect::from_xywh(2, 2, 16, 12),
            None,
        );

        // Verify all 4 corners remain exactly 2x2 unstretched.
        for dy in 0..2 {
            for dx in 0..2 {
                assert_eq!(read_px(&fb, fb_w, 2 + dx, 2 + dy), tl);
                assert_eq!(read_px(&fb, fb_w, 16 + dx, 2 + dy), tr);
                assert_eq!(read_px(&fb, fb_w, 2 + dx, 12 + dy), bl);
                assert_eq!(read_px(&fb, fb_w, 16 + dx, 12 + dy), br);
            }
        }

        // Verify stretched top/bottom/left/right edges.
        for x in 4..16 {
            assert_eq!(read_px(&fb, fb_w, x, 2), top);
            assert_eq!(read_px(&fb, fb_w, x, 3), top);
            assert_eq!(read_px(&fb, fb_w, x, 12), bottom);
            assert_eq!(read_px(&fb, fb_w, x, 13), bottom);
        }
        for y in 4..12 {
            assert_eq!(read_px(&fb, fb_w, 2, y), left);
            assert_eq!(read_px(&fb, fb_w, 3, y), left);
            assert_eq!(read_px(&fb, fb_w, 16, y), right);
            assert_eq!(read_px(&fb, fb_w, 17, y), right);
        }

        // Verify stretched center.
        for y in 4..12 {
            for x in 4..16 {
                assert_eq!(read_px(&fb, fb_w, x, y), center);
            }
        }

        // Verify outside dst_rect was untouched.
        assert_eq!(read_px(&fb, fb_w, 0, 0), [0, 0, 0, 0]);
        assert_eq!(read_px(&fb, fb_w, 18, 14), [0, 0, 0, 0]);
    }

    #[test]
    fn nine_slice_tiling_repeats_center_pattern() {
        // 4x4 sprite with 1px margins and a 2x2 checkerboard center.
        let mut pixels = Vec::with_capacity(4 * 4 * 4);
        let border = [10, 20, 30, 255];
        let a = [200, 10, 10, 255];
        let b = [10, 10, 200, 255];
        for y in 0..4 {
            for x in 0..4 {
                let c = if x == 0 || x == 3 || y == 0 || y == 3 {
                    border
                } else if (x + y) % 2 == 0 {
                    a
                } else {
                    b
                };
                pixels.extend_from_slice(&c);
            }
        }

        let sprite = NineSliceSprite::new(4, 4, pixels, SizingMargins::uniform(1))
            .with_sizing_type(SizingType::Tile);

        let mut fb = vec![0u8; (8 * 8 * 4) as usize];
        draw_nine_slice(&mut fb, 8, 8, &sprite, 0, Rect::from_xywh(0, 0, 8, 8), None);

        // Corners stay border color.
        assert_eq!(read_px(&fb, 8, 0, 0), border);
        assert_eq!(read_px(&fb, 8, 7, 7), border);
        // Center tiles 2x2 pattern across 1..7 x 1..7.
        assert_eq!(read_px(&fb, 8, 1, 1), a);
        assert_eq!(read_px(&fb, 8, 2, 1), b);
        assert_eq!(read_px(&fb, 8, 3, 1), a);
        assert_eq!(read_px(&fb, 8, 4, 1), b);
        assert_eq!(read_px(&fb, 8, 1, 2), b);
        assert_eq!(read_px(&fb, 8, 2, 2), a);
    }

    #[test]
    fn nine_slice_magenta_chroma_key_and_vertical_state_strip() {
        // 3 states stacked vertically, each 4x4 (total 4x12).
        // Corner (0,0) in each state is magenta (#FF00FF), rest is unique state color.
        let state_colors = [
            [10, 100, 200, 255],
            [20, 180, 90, 255],
            [220, 80, 40, 255],
        ];
        let mut pixels = Vec::with_capacity(4 * 12 * 4);
        for &sc in &state_colors {
            for y in 0..4 {
                for x in 0..4 {
                    if x == 0 && y == 0 {
                        pixels.extend_from_slice(&[255, 0, 255, 255]);
                    } else {
                        pixels.extend_from_slice(&sc);
                    }
                }
            }
        }

        let sprite = NineSliceSprite::new(4, 12, pixels, SizingMargins::uniform(1))
            .with_state_strip(ImageLayout::Vertical, 3)
            .with_magenta_key();

        let bg = [77, 88, 99, 255];
        for (idx, &expected) in state_colors.iter().enumerate() {
            let mut fb = Vec::with_capacity(8 * 8 * 4);
            for _ in 0..(8 * 8) {
                fb.extend_from_slice(&bg);
            }
            let state_id = (idx as i32) + 1;
            draw_nine_slice_state_id(&mut fb, 8, 8, &sprite, state_id, Rect::from_xywh(0, 0, 8, 8), None);

            // Top-left pixel was magenta -> skipped, leaving background intact!
            assert_eq!(read_px(&fb, 8, 0, 0), bg);
            // Adjacent corner/edge and center pixels use the selected state color.
            assert_eq!(read_px(&fb, 8, 7, 0), expected);
            assert_eq!(read_px(&fb, 8, 4, 4), expected);
        }

        // Clamping: state_id = 0 -> state 0; state_id = 99 -> state 2.
        assert_eq!(sprite.state_index_from_id(0), 0);
        assert_eq!(sprite.state_index_from_id(1), 0);
        assert_eq!(sprite.state_index_from_id(2), 1);
        assert_eq!(sprite.state_index_from_id(3), 2);
        assert_eq!(sprite.state_index_from_id(99), 2);
    }

    #[test]
    fn nine_slice_horizontal_state_strip_and_alpha_blending() {
        // 3 states laid out horizontally, each 2x2 (total 6x2).
        // Straight alpha at 50% (a = 128).
        let mut pixels = vec![0u8; 6 * 2 * 4];
        let colors = [
            [200, 0, 0, 128],
            [0, 200, 0, 128],
            [0, 0, 200, 128],
        ];
        for (s, &c) in colors.iter().enumerate() {
            for y in 0..2 {
                for x in 0..2 {
                    let px_idx = ((y * 6 + (s * 2 + x)) * 4) as usize;
                    pixels[px_idx..px_idx + 4].copy_from_slice(&c);
                }
            }
        }

        let sprite = NineSliceSprite::new(6, 2, pixels, SizingMargins::default())
            .with_state_strip(ImageLayout::Horizontal, 3)
            .with_alpha_mode(AlphaMode::StraightAlpha);

        let mut fb = Vec::with_capacity(4 * 4 * 4);
        for _ in 0..16 {
            fb.extend_from_slice(&[100, 100, 100, 255]);
        }

        // Draw state 2 (green 200 at alpha 128 over gray 100).
        draw_nine_slice_state_id(&mut fb, 4, 4, &sprite, 2, Rect::from_xywh(0, 0, 4, 4), None);
        let blended = read_px(&fb, 4, 1, 1);
        // R: (0*128 + 100*127 + 127)/255 = 50, G: (200*128 + 100*127 + 127)/255 = 150
        assert_eq!(blended[0], 50);
        assert_eq!(blended[1], 150);
        assert_eq!(blended[2], 50);
        assert_eq!(blended[3], 255);
    }

    #[test]
    fn nine_slice_border_only_and_truesize_alignment() {
        let pixels = make_labeled_9slice_frame(
            [1, 1, 1, 255],
            [2, 2, 2, 255],
            [3, 3, 3, 255],
            [4, 4, 4, 255],
            [5, 5, 5, 255],
            [6, 6, 6, 255],
            [7, 7, 7, 255],
            [8, 8, 8, 255],
            [9, 9, 9, 255],
        );
        let sprite = NineSliceSprite::new(6, 6, pixels.clone(), SizingMargins::uniform(2))
            .with_border_only(true);
        let mut fb = vec![42u8; 10 * 10 * 4];
        draw_nine_slice(&mut fb, 10, 10, &sprite, 0, Rect::from_xywh(0, 0, 10, 10), None);
        assert_eq!(read_px(&fb, 10, 0, 0), [1, 1, 1, 255]);
        // Center untouched because border_only = true.
        assert_eq!(read_px(&fb, 10, 5, 5), [42, 42, 42, 42]);

        // TrueSize centered inside 12x12 -> occupies 3..9 x 3..9.
        let ts_sprite = NineSliceSprite::new(6, 6, pixels, SizingMargins::default())
            .with_sizing_type(SizingType::TrueSize)
            .with_alignment(HAlign::Center, VAlign::Center);
        let mut fb2 = vec![0u8; 12 * 12 * 4];
        draw_nine_slice(&mut fb2, 12, 12, &ts_sprite, 0, Rect::from_xywh(0, 0, 12, 12), None);
        assert_eq!(read_px(&fb2, 12, 0, 0), [0, 0, 0, 0]);
        assert_eq!(read_px(&fb2, 12, 3, 3), [1, 1, 1, 255]);
        assert_eq!(read_px(&fb2, 12, 8, 8), [4, 4, 4, 255]);
    }

    #[test]
    fn full_draw_list_execution_clipping_and_stats() {
        let mut list = WinDrawList::new();

        // 1. Fill background.
        list.fill_rect(Rect::from_xywh(0, 0, 64, 48), Rgba::rgb(20, 30, 40));

        // 2. Horizontal gradient title bar.
        list.gradient_fill(
            Rect::from_xywh(4, 4, 56, 10),
            Rgba::rgb(0, 60, 180),
            Rgba::rgb(120, 180, 255),
            GradientDirection::Horizontal,
        );

        // 3. DrawEdge raised box.
        list.draw_edge(Rect::from_xywh(4, 16, 24, 24), EDGE_RAISED, BF_RECT | BF_MIDDLE);

        // 4. DrawThemeBackground using registered 9-slice button sprite.
        let mut provider = MapThemeProvider::new();
        let btn_pixels = make_labeled_9slice_frame(
            [240, 240, 240, 255],
            [240, 240, 240, 255],
            [160, 160, 160, 255],
            [160, 160, 160, 255],
            [230, 230, 230, 255],
            [170, 170, 170, 255],
            [220, 220, 220, 255],
            [180, 180, 180, 255],
            [210, 210, 210, 255],
        );
        provider.insert_part_sprite(
            ThemeClass::Button,
            1,
            NineSliceSprite::new(6, 6, btn_pixels, SizingMargins::uniform(2)),
        );
        list.draw_theme_background(ThemeClass::Button, 1, 1, Rect::from_xywh(32, 16, 28, 20));

        // 5. DrawThemeText inside the button.
        list.draw_theme_text(
            ThemeClass::Button,
            1,
            1,
            "OK",
            Rect::from_xywh(32, 16, 28, 20),
            TextStyle {
                font_height: 7,
                bold: false,
                color: Rgba::rgb(10, 10, 10),
                flags: DT_CENTER | DT_VCENTER,
            },
        );

        // 6. SetClip restricts FillRect to a small window, then ClearClip restores full bounds.
        list.set_clip(Rect::from_xywh(0, 40, 10, 8));
        list.fill_rect(Rect::from_xywh(0, 40, 64, 8), Rgba::rgb(255, 0, 0));
        list.clear_clip();
        list.line(0, 47, 63, 47, Rgba::rgb(0, 255, 0), 1);

        // Verify recorder stats before execution.
        let rec_stats = list.stats();
        assert_eq!(rec_stats.fill_rect, 2);
        assert_eq!(rec_stats.gradient_fill, 1);
        assert_eq!(rec_stats.draw_edge, 1);
        assert_eq!(rec_stats.draw_theme_background, 1);
        assert_eq!(rec_stats.draw_theme_text, 1);
        assert_eq!(rec_stats.set_clip, 1);
        assert_eq!(rec_stats.clear_clip, 1);
        assert_eq!(rec_stats.line, 1);
        assert_eq!(rec_stats.total(), 9);

        let mut fb = vec![0u8; 64 * 48 * 4];
        let exec = WinDrawExecutor::new();
        let report = exec.execute(&list, &provider, &mut fb, 64, 48);

        assert_eq!(report.stats, rec_stats);
        assert_eq!(report.theme_sprite_hits, 1);
        assert_eq!(report.theme_sprite_misses, 0);

        // Background outside all shapes.
        assert_eq!(read_px(&fb, 64, 0, 0), [20, 30, 40, 255]);

        // Gradient endpoints.
        assert_eq!(read_px(&fb, 64, 4, 6), [0, 60, 180, 255]);
        assert_eq!(read_px(&fb, 64, 59, 6), [120, 180, 255, 255]);

        // DrawEdge raised box interior filled with btn_face.
        assert_eq!(
            read_px(&fb, 64, 14, 26),
            exec.palette.btn_face.to_bytes()
        );

        // Theme button corner pixel preserved.
        assert_eq!(read_px(&fb, 64, 32, 16), [240, 240, 240, 255]);

        // Theme text rendered at least one dark glyph pixel inside button rect.
        let mut text_pixels = 0u32;
        for y in 18..34 {
            for x in 34..58 {
                if read_px(&fb, 64, x, y) == [10, 10, 10, 255] {
                    text_pixels += 1;
                }
            }
        }
        assert!(text_pixels >= 10, "expected rendered OK glyph pixels, got {text_pixels}");

        // SetClip restricted the red FillRect to x in 0..10.
        assert_eq!(read_px(&fb, 64, 5, 42), [255, 0, 0, 255]);
        assert_eq!(read_px(&fb, 64, 20, 42), [20, 30, 40, 255]);

        // ClearClip allowed the green bottom line to reach x = 60.
        assert_eq!(read_px(&fb, 64, 60, 47), [0, 255, 0, 255]);
    }

    #[test]
    fn theme_class_roundtrip_all_19_variants() {
        let all = [
            ThemeClass::Window,
            ThemeClass::Taskbar,
            ThemeClass::TrayNotify,
            ThemeClass::StartPanel,
            ThemeClass::Button,
            ThemeClass::Scrollbar,
            ThemeClass::Tab,
            ThemeClass::Header,
            ThemeClass::Toolbar,
            ThemeClass::Edit,
            ThemeClass::ComboBox,
            ThemeClass::ListView,
            ThemeClass::TreeView,
            ThemeClass::Menu,
            ThemeClass::Status,
            ThemeClass::Rebar,
            ThemeClass::ExplorerBar,
            ThemeClass::Progress,
            ThemeClass::Tooltip,
        ];
        for cls in all {
            let name = cls.as_class_name();
            assert_eq!(ThemeClass::from_class_name(name), Some(cls));
            assert_eq!(
                ThemeClass::from_class_name(&name.to_ascii_lowercase()),
                Some(cls)
            );
        }
        assert_eq!(ThemeClass::from_class_name("UNKNOWN"), None);
    }

    #[test]
    fn nine_slice_premultiplied_alpha_and_shrunk_margins() {
        // 4x4 premultiplied alpha sprite: 50% red premultiplied = [128, 0, 0, 128].
        let mut pixels = Vec::with_capacity(4 * 4 * 4);
        for _ in 0..16 {
            pixels.extend_from_slice(&[128, 0, 0, 128]);
        }
        let sprite = NineSliceSprite::new(4, 4, pixels, SizingMargins::uniform(2))
            .with_alpha_mode(AlphaMode::PremultipliedAlpha);

        let mut fb = Vec::with_capacity(4 * 4 * 4);
        for _ in 0..16 {
            fb.extend_from_slice(&[0, 200, 0, 255]);
        }

        // Draw into a 2x2 rect (smaller than margins 2+2 = 4 -> proportional shrink).
        draw_nine_slice(&mut fb, 4, 4, &sprite, 0, Rect::from_xywh(1, 1, 2, 2), None);
        let out = read_px(&fb, 4, 1, 1);
        // R = 128 + 0 = 128, G = 0 + (200 * 127 + 127)/255 = 100, B = 0, A = 255.
        assert_eq!(out, [128, 100, 0, 255]);
        assert_eq!(read_px(&fb, 4, 0, 0), [0, 200, 0, 255]);
    }

    #[test]
    fn all_remaining_gdi_calls_execute_and_count() {
        let mut list = WinDrawList::new();
        let mut provider = MapThemeProvider::new();

        list.fill_rect(Rect::from_xywh(0, 0, 48, 32), Rgba::rgb(30, 30, 30));
        list.frame_rect(Rect::from_xywh(1, 1, 10, 10), Rgba::rgb(255, 255, 0), 1);
        list.draw_frame_control(
            Rect::from_xywh(12, 1, 12, 12),
            DFC_CAPTION,
            DFCS_CAPTIONCLOSE,
        );
        list.ext_text_out(
            2,
            14,
            Some(Rect::from_xywh(2, 14, 24, 9)),
            Some(Rgba::rgb(0, 0, 128)),
            "XP",
            TextStyle {
                font_height: 7,
                bold: true,
                color: Rgba::WHITE,
                flags: DT_LEFT | DT_TOP,
            },
        );

        let icon_bmp = BitmapData::solid(4, 4, Rgba::new(0, 255, 128, 255));
        provider.insert_icon(7, icon_bmp.clone());
        list.draw_icon(26, 2, 4, 4, 7);
        list.draw_icon_pixels(32, 2, 4, 4, 8, icon_bmp.clone());

        let src_bmp = BitmapData::solid(4, 4, Rgba::rgb(10, 200, 30));
        list.bit_blt(26, 10, 4, 4, src_bmp.clone(), 0, 0, ROP_SRCCOPY);
        list.stretch_blt(
            Rect::from_xywh(32, 10, 8, 8),
            src_bmp,
            Rect::from_xywh(0, 0, 4, 4),
            ROP_SRCCOPY,
        );
        let alpha_src = BitmapData::solid(4, 4, Rgba::new(200, 0, 0, 128));
        list.alpha_blend(
            Rect::from_xywh(26, 20, 8, 8),
            alpha_src,
            Rect::from_xywh(0, 0, 4, 4),
            BlendOp::default(),
        );

        let mut fb = vec![0u8; 48 * 32 * 4];
        let exec = WinDrawExecutor::new();
        let report = exec.execute(&list, &provider, &mut fb, 48, 32);

        assert_eq!(report.stats.frame_rect, 1);
        assert_eq!(report.stats.draw_frame_control, 1);
        assert_eq!(report.stats.ext_text_out, 1);
        assert_eq!(report.stats.draw_icon_ex, 2);
        assert_eq!(report.stats.bit_blt, 1);
        assert_eq!(report.stats.stretch_blt, 1);
        assert_eq!(report.stats.alpha_blend, 1);
        assert_eq!(report.stats.total(), 9);

        assert_eq!(read_px(&fb, 48, 1, 1), [255, 255, 0, 255]);
        assert_eq!(read_px(&fb, 48, 27, 3), [0, 255, 128, 255]);
        assert_eq!(read_px(&fb, 48, 33, 3), [0, 255, 128, 255]);
        assert_eq!(read_px(&fb, 48, 27, 11), [10, 200, 30, 255]);
        assert_eq!(read_px(&fb, 48, 38, 16), [10, 200, 30, 255]);
        // AlphaBlend: R=(200*128 + 30*127 + 127)/255 = 115
        let blended = read_px(&fb, 48, 28, 22);
        assert_eq!(blended[0], 115);
    }
}
