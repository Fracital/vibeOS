//! Exact Windows XP Luna Theme Engine (`Blue` / `NormalColor`, `OliveGreen` /
//! `HomeStead`, and `Silver` / `Metallic`), ported from Windows XP SP1
//! `shell/themes/themedir/luna/` with a pure `no_std` + `alloc` PE `.rsrc`
//! `luna.msstyles` parser and procedural 9-slice RGBA32 sprite generator.
//!
//! Submodules:
//! - [`luna_metrics`]: Exact XP Luna `SysColors`, `SysMetrics`, `Window`,
//!   `Taskbar`, `StartButton`, `TrayNotify`, `StartPanel`, `ExplorerBar`, and
//!   common control metrics for all 3 color schemes.
//! - [`luna_msstyles_parser`]: Pure `no_std` PE32/PE32+ `.rsrc` parser for
//!   `luna.msstyles` (`RT_BITMAP` 24-bit BGR / 32-bit BGRA DIBs with `#FF00FF`
//!   magenta transparency + UTF-16LE `TEXTFILE` `.ini` sections).
//! - [`luna_sprites`]: Procedural 9-slice RGBA32 sprite generator and blitter
//!   for all 19 core XP Luna parts across Blue, Olive Green, and Silver.

#![forbid(unsafe_code)]

extern crate alloc;

pub mod luna_metrics;
pub mod luna_msstyles_parser;
pub mod luna_sprites;

pub use luna_metrics::{
    sample_gradient, ControlMetrics, ExplorerBarMetrics, FontSpec, GradientStop, LunaColorScheme,
    LunaResourceNames, LunaSizeScheme, LunaThemeMetrics, Margins, Rgb, Rgba, ShadowSpec,
    StartButtonMetrics, StartPanelMetrics, SysColors, SysMetrics, TaskbarMetrics,
    TrayNotifyMetrics, WindowMetrics,
};
pub use luna_msstyles_parser::{
    build_synthetic_msstyles_pe, decode_dib_bitmap, decode_utf16le_text, encode_dib_24bpp,
    encode_dib_32bpp, encode_utf16le_with_bom, image_file_to_resource_name, DecodedBitmap,
    LoadedMsstylesSprite, MsstylesArchive, MsstylesError, MsstylesIni, ResourceKey,
    LUNA_MAGENTA_KEY, RT_BITMAP,
};
pub use luna_sprites::{
    generate_all_for_scheme, generate_sprite, LunaPart, LunaPartState, LunaSprite,
};

/// Unified Windows XP Luna theme runtime combining exact metrics, optional
/// loaded `luna.msstyles` PE resources, and procedural 9-slice fallback sprites.
#[derive(Debug, Clone)]
pub struct LunaThemeEngine {
    scheme: LunaColorScheme,
    size: LunaSizeScheme,
    metrics: LunaThemeMetrics,
    archive: Option<MsstylesArchive>,
}

impl LunaThemeEngine {
    /// Create a procedural Luna theme engine for `scheme` at `NormalSize`.
    pub const fn new(scheme: LunaColorScheme) -> Self {
        Self {
            scheme,
            size: LunaSizeScheme::NormalSize,
            metrics: LunaThemeMetrics::for_scheme(scheme),
            archive: None,
        }
    }

    /// Create a Luna theme engine backed by real `luna.msstyles` PE bytes.
    pub fn from_msstyles(
        scheme: LunaColorScheme,
        pe_bytes: &[u8],
    ) -> Result<Self, MsstylesError> {
        let archive = MsstylesArchive::parse(pe_bytes)?;
        Ok(Self {
            scheme,
            size: LunaSizeScheme::NormalSize,
            metrics: LunaThemeMetrics::for_scheme(scheme),
            archive: Some(archive),
        })
    }

    /// Active color scheme (`Blue`, `OliveGreen`, or `Silver`).
    pub const fn scheme(&self) -> LunaColorScheme {
        self.scheme
    }

    /// Active font size scheme.
    pub const fn size(&self) -> LunaSizeScheme {
        self.size
    }

    /// Exact theme metrics for the active scheme and size.
    pub const fn metrics(&self) -> &LunaThemeMetrics {
        &self.metrics
    }

    /// Switch the active color scheme while retaining any loaded `.msstyles` archive.
    pub fn set_scheme(&mut self, scheme: LunaColorScheme) {
        self.scheme = scheme;
        self.metrics = LunaThemeMetrics::for_scheme_and_size(scheme, self.size);
    }

    /// Switch the active font size scheme.
    pub fn set_size(&mut self, size: LunaSizeScheme) {
        self.size = size;
        self.metrics = LunaThemeMetrics::for_scheme_and_size(self.scheme, size);
    }

    /// Access the loaded `MsstylesArchive`, if any.
    pub fn archive(&self) -> Option<&MsstylesArchive> {
        self.archive.as_ref()
    }

    /// Resolve a 9-slice sprite for `(part, state)`.
    ///
    /// If a `luna.msstyles` archive is loaded and contains the part's INI section
    /// and bitmap resource, returns the decoded `.msstyles` sprite; otherwise
    /// generates the exact procedural Luna sprite.
    pub fn sprite(&self, part: LunaPart, state: LunaPartState) -> LunaSprite {
        if let Some(ref archive) = self.archive {
            if let Ok(loaded) = archive.load_sprite(self.scheme, part.ini_section()) {
                return LunaSprite {
                    part,
                    state,
                    scheme: self.scheme,
                    width: loaded.bitmap.width,
                    height: loaded.bitmap.height,
                    sizing_margins: loaded.sizing_margins,
                    content_margins: loaded.content_margins,
                    pixels: loaded.bitmap.pixels,
                };
            }
        }
        generate_sprite(self.scheme, part, state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    #[test]
    fn test_all_three_luna_schemes_exact_metrics_and_colors() {
        // Luna Blue (NormalColor)
        let blue = LunaThemeMetrics::for_scheme(LunaColorScheme::Blue);
        assert_eq!(blue.scheme.ini_scheme_name(), "NormalColor");
        assert_eq!(blue.scheme.ini_resource_name(), "NORMALBLUE_INI");
        assert_eq!(blue.sys_colors.btn_face.to_hex(), 0xECE9D8);
        assert_eq!(blue.sys_colors.active_caption.to_hex(), 0x0054E3);
        assert_eq!(blue.sys_colors.highlight.to_hex(), 0x316AC5);
        assert_eq!(blue.sys_colors.menu_bar.to_hex(), 0xECE9D8);
        assert_eq!(blue.sys_colors.info_bk.to_hex(), 0xFFFFE1);
        assert_eq!(blue.sys_metrics.caption_font.family, "Trebuchet MS");
        assert_eq!(blue.sys_metrics.caption_font.size_pt, 10);
        assert!(blue.sys_metrics.caption_font.bold);

        // Window metrics (SM_CXSIZEFRAME = 4px, caption_h = 30px, 6px rounded corners, 21x21 buttons)
        assert_eq!(blue.window.caption_height, 30);
        assert_eq!(blue.window.top_corner_radius, 6);
        assert_eq!(blue.window.border_left, 4);
        assert_eq!(blue.window.border_right, 4);
        assert_eq!(blue.window.border_bottom, 4);
        assert_eq!(blue.window.icon_pos(), (8, 7));
        assert_eq!(blue.window.title_x(), 28);
        assert_eq!(blue.window.button_width, 21);
        assert_eq!(blue.window.button_height, 21);
        assert_eq!(blue.window.button_gap, 2);
        assert_eq!(blue.window.max_right_offset - blue.window.close_right_offset, 23);
        assert_eq!(blue.window.min_right_offset - blue.window.max_right_offset, 23);
        assert_eq!(blue.window.text_shadow.offset_x, 1);
        assert_eq!(blue.window.text_shadow.offset_y, 1);
        assert_eq!(blue.window.text_shadow.color.to_hex(), 0x0A1883);
        assert_eq!(blue.window.caption_sizing_margins, Margins::new(28, 35, 9, 17));
        assert_eq!(blue.window.active_border_mid.to_hex(), 0x0054E3);

        // Verify 21x21 Luna Blue WpMinButton carries crisp white glyph + #0A1883 1px drop shadow.
        let min_sp = generate_sprite(LunaColorScheme::Blue, LunaPart::WpMinButton, LunaPartState::Normal);
        assert_eq!(min_sp.width, 21);
        assert_eq!(min_sp.height, 21);
        let glyph_off = ((14 * 21 + 10) * 4) as usize;
        assert_eq!(&min_sp.pixels[glyph_off..glyph_off + 4], &[255, 255, 255, 255]);
        let shadow_off = ((16 * 21 + 10) * 4) as usize;
        assert_eq!(&min_sp.pixels[shadow_off..shadow_off + 4], &[0x0A, 0x18, 0x83, 255]);

        // Taskbar metrics
        assert_eq!(blue.taskbar.height, 30);
        assert_eq!(blue.taskbar.top_edge.to_hex(), 0x3168D5);
        assert_eq!(blue.taskbar.top_highlight.to_hex(), 0x4993E6);
        assert_eq!(blue.taskbar.body_top.to_hex(), 0x245EDC);
        assert_eq!(blue.taskbar.bottom_shadow.to_hex(), 0x1941A5);
        assert_eq!(blue.taskbar.sizing_margins, Margins::new(0, 0, 15, 11));

        // Start button metrics
        assert_eq!(blue.start_button.width, 98);
        assert_eq!(blue.start_button.height, 30);
        assert_eq!(blue.start_button.grad_top.to_hex(), 0x3C9F3C);
        assert_eq!(blue.start_button.grad_mid.to_hex(), 0x2B8A2B);
        assert_eq!(blue.start_button.grad_bottom.to_hex(), 0x1D7E1D);
        assert_eq!(blue.start_button.label, "start");
        assert_eq!(blue.start_button.text_shadow.color.to_hex(), 0x454C10);

        // Tray notify metrics
        assert_eq!(blue.tray_notify.grad_top.to_hex(), 0x0F8FEF);
        assert_eq!(blue.tray_notify.grad_bottom.to_hex(), 0x1290E9);
        assert_eq!(blue.tray_notify.left_divider.to_hex(), 0x095BC9);
        assert_eq!(blue.tray_notify.sizing_margins, Margins::new(34, 10, 12, 12));

        // StartPanel two-column metrics
        assert_eq!(blue.start_panel.width, 380);
        assert_eq!(blue.start_panel.header_height, 54);
        assert_eq!(blue.start_panel.left_col_width, 190);
        assert_eq!(blue.start_panel.right_col_width, 190);
        assert_eq!(blue.start_panel.footer_height, 42);
        assert_eq!(blue.start_panel.avatar_size, 48);
        assert_eq!(blue.start_panel.header_grad_top.to_hex(), 0x1D56C8);
        assert_eq!(blue.start_panel.header_grad_bottom.to_hex(), 0x4282E6);
        assert_eq!(blue.start_panel.left_bg.to_hex(), 0xFFFFFF);
        assert_eq!(blue.start_panel.right_bg.to_hex(), 0xD3E5FA);
        assert_eq!(blue.start_panel.right_left_border.to_hex(), 0x95BDEE);
        assert_eq!(blue.start_panel.outer_frame_dark.to_hex(), 0x0A246A);
        assert_eq!(blue.start_panel.outer_frame_light.to_hex(), 0x245EDC);

        // Explorer Common Tasks Pane metrics
        assert_eq!(blue.explorer_bar.pane_backdrop_top.to_hex(), 0x7BA2E7);
        assert_eq!(blue.explorer_bar.pane_backdrop_bottom.to_hex(), 0x6375D6);
        assert_eq!(blue.explorer_bar.normal_head_left.to_hex(), 0xFFFFFF);
        assert_eq!(blue.explorer_bar.normal_head_right.to_hex(), 0xC6D3F7);
        assert_eq!(blue.explorer_bar.normal_body_bg.to_hex(), 0xD6DFF7);
        assert_eq!(blue.explorer_bar.normal_body_border.to_hex(), 0xFFFFFF);
        assert_eq!(blue.explorer_bar.normal_body_text.to_hex(), 0x215DC6);

        // Luna Olive Green (HomeStead)
        let olive = LunaThemeMetrics::for_scheme(LunaColorScheme::OliveGreen);
        assert_eq!(olive.scheme.ini_scheme_name(), "HomeStead");
        assert_eq!(olive.scheme.ini_resource_name(), "HOMESTEAD_INI");
        assert_eq!(olive.sys_colors.active_caption.to_hex(), 0x8BA169);
        assert_eq!(olive.sys_colors.highlight.to_hex(), 0x93A070);
        assert_eq!(olive.window.text_shadow.color.to_hex(), 0x41400A);
        assert_eq!(olive.taskbar.sizing_margins, Margins::new(0, 0, 17, 12));
        assert_eq!(olive.explorer_bar.normal_body_bg.to_hex(), 0xF6F6EC);
        assert_eq!(olive.explorer_bar.special_head_left.to_hex(), 0x778C40);

        // Luna Silver (Metallic)
        let silver = LunaThemeMetrics::for_scheme(LunaColorScheme::Silver);
        assert_eq!(silver.scheme.ini_scheme_name(), "Metallic");
        assert_eq!(silver.scheme.ini_resource_name(), "METALLIC_INI");
        assert_eq!(silver.sys_colors.btn_face.to_hex(), 0xE0DFE3);
        assert_eq!(silver.sys_colors.menu_bar.to_hex(), 0xE0E2EB);
        assert_eq!(silver.sys_colors.caption_text.to_hex(), 0x0E1010);
        assert_eq!(silver.window.text_shadow.color.to_hex(), 0xC7C2D1);
        assert_eq!(silver.explorer_bar.normal_body_bg.to_hex(), 0xF0F1F5);
        assert_eq!(silver.explorer_bar.special_head_left.to_hex(), 0x777792);
    }

    #[test]
    fn test_msstyles_pe_parser_bitmaps_and_utf16_ini() {
        // 4x2 24-bit bottom-up DIB with #FF00FF magenta corners and #0054E3 Luna Blue body
        let magenta = LUNA_MAGENTA_KEY;
        let luna_blue = Rgb::from_hex(0x0054E3);
        let dib24 = encode_dib_24bpp(
            4,
            2,
            false,
            &[
                magenta, luna_blue, luna_blue, magenta, luna_blue, luna_blue, luna_blue, luna_blue,
            ],
        );

        // 2x2 32-bit top-down DIB with explicit alpha
        let dib32 = encode_dib_32bpp(
            2,
            2,
            true,
            &[
                [0x3C, 0x9F, 0x3C, 0xFF],
                [0x2B, 0x8A, 0x2B, 0x80],
                [0x1D, 0x7E, 0x1D, 0xFF],
                [0x00, 0x00, 0x00, 0x00],
            ],
        );

        let blue_ini_utf16 = encode_utf16le_with_bom(
            "[Window]\r\nTextShadowOffset = 1, 1\r\nTextShadowColor = 10 24 131\r\n\
             [Window.Caption]\r\nImageFile = Blue\\FrameCaption.bmp\r\n\
             SizingMargins = 28, 35, 9, 17\r\nContentMargins = 1, 1, 1, 1\r\n\
             ImageCount = 2\r\nTransparent = True\r\n",
        );
        let homestead_ini_utf16 = encode_utf16le_with_bom(
            "[SysMetrics]\r\nActiveCaption = 139 161 105\r\n",
        );
        let metallic_ini_utf16 = encode_utf16le_with_bom(
            "[SysMetrics]\r\nBtnface = 224 223 227\r\n",
        );

        let pe = build_synthetic_msstyles_pe(
            &[
                ("BLUE_FRAMECAPTION_BMP", &dib24),
                ("BLUE_STARTBUTTON_BMP", &dib32),
            ],
            &[
                ("NORMALBLUE_INI", &blue_ini_utf16),
                ("HOMESTEAD_INI", &homestead_ini_utf16),
                ("METALLIC_INI", &metallic_ini_utf16),
            ],
        );

        let archive = MsstylesArchive::parse(&pe).expect("synthetic PE .msstyles must parse");
        assert_eq!(archive.bitmap_names().len(), 2);
        assert_eq!(archive.textfile_names().len(), 3);

        // Verify UTF-16LE INI parsing for all 3 schemes
        let ini_blue = archive.load_ini(LunaColorScheme::Blue).unwrap();
        assert_eq!(
            ini_blue.get_rgb("Window", "TextShadowColor"),
            Some(Rgb::new(10, 24, 131))
        );
        assert_eq!(
            ini_blue.get_margins("Window.Caption", "SizingMargins"),
            Some(Margins::new(28, 35, 9, 17))
        );

        let ini_olive = archive.load_ini(LunaColorScheme::OliveGreen).unwrap();
        assert_eq!(
            ini_olive.get_rgb("SysMetrics", "ActiveCaption"),
            Some(Rgb::new(139, 161, 105))
        );

        let ini_silver = archive.load_ini(LunaColorScheme::Silver).unwrap();
        assert_eq!(
            ini_silver.get_rgb("SysMetrics", "Btnface"),
            Some(Rgb::new(224, 223, 227))
        );

        // Verify load_sprite resolves ImageFile -> BLUE_FRAMECAPTION_BMP and applies magenta key
        let cap = archive
            .load_sprite(LunaColorScheme::Blue, "Window.Caption")
            .expect("Window.Caption sprite must load");
        assert_eq!(cap.resource_name, "BLUE_FRAMECAPTION_BMP");
        assert_eq!(cap.sizing_margins, Margins::new(28, 35, 9, 17));
        assert_eq!(cap.content_margins, Margins::new(1, 1, 1, 1));
        assert_eq!(cap.image_count, 2);
        assert_eq!(cap.bitmap.width, 4);
        assert_eq!(cap.bitmap.height, 2);
        // Top-left (0,0) is magenta -> alpha 0
        assert_eq!(cap.bitmap.pixels[3], 0);
        // (1,0) is #0054E3 -> opaque
        assert_eq!(&cap.bitmap.pixels[4..8], &[0x00, 0x54, 0xE3, 0xFF]);
        // Top-right (3,0) is magenta -> alpha 0
        assert_eq!(cap.bitmap.pixels[3 * 4 + 3], 0);

        // Verify 32-bit top-down DIB preserves per-pixel alpha
        let sb = archive
            .load_bitmap("BLUE_STARTBUTTON_BMP", None)
            .expect("32-bit DIB must decode");
        assert_eq!(sb.width, 2);
        assert_eq!(sb.height, 2);
        assert_eq!(&sb.pixels[0..4], &[0x3C, 0x9F, 0x3C, 0xFF]);
        assert_eq!(&sb.pixels[4..8], &[0x2B, 0x8A, 0x2B, 0x80]);
        assert_eq!(&sb.pixels[12..16], &[0x00, 0x00, 0x00, 0x00]);

        // Verify LunaThemeEngine uses archive sprite when present and falls back otherwise
        let engine = LunaThemeEngine::from_msstyles(LunaColorScheme::Blue, &pe).unwrap();
        let loaded_cap = engine.sprite(LunaPart::WpCaption, LunaPartState::Normal);
        assert_eq!(loaded_cap.width, 4);
        assert_eq!(loaded_cap.height, 2);
        let fallback_tb = engine.sprite(LunaPart::TbpBackgroundBottom, LunaPartState::Normal);
        assert_eq!(fallback_tb.height, 30);
        assert!(fallback_tb.is_non_blank());
    }

    #[test]
    fn test_all_procedural_sprites_all_schemes_and_rounded_corners() {
        for &scheme in &LunaColorScheme::ALL {
            let sprites = generate_all_for_scheme(scheme);
            assert_eq!(sprites.len(), LunaPart::ALL.len());

            for s in &sprites {
                assert!(s.width > 0 && s.height > 0);
                assert_eq!(s.pixels.len(), (s.width * s.height * 4) as usize);
                assert!(
                    s.is_non_blank(),
                    "sprite {:?} in scheme {:?} must be non-blank",
                    s.part,
                    scheme
                );
            }

            // Rounded-top Window Caption: (0,0) and (w-1,0) must be transparent
            let cap = generate_sprite(scheme, LunaPart::WpCaption, LunaPartState::Normal);
            assert_eq!(cap.height, 30);
            assert_eq!(cap.sizing_margins, Margins::new(28, 35, 9, 17));
            assert_eq!(cap.pixel(0, 0).a, 0);
            assert_eq!(cap.pixel(cap.width - 1, 0).a, 0);
            assert_eq!(cap.pixel(cap.width / 2, cap.height / 2).a, 255);

            // 21x21 rounded-square Close button: all 4 outer corners transparent, center opaque
            let close = generate_sprite(scheme, LunaPart::WpCloseButton, LunaPartState::Normal);
            assert_eq!(close.width, 21);
            assert_eq!(close.height, 21);
            assert_eq!(close.sizing_margins, Margins::new(5, 5, 5, 5));
            assert_eq!(close.pixel(0, 0).a, 0);
            assert_eq!(close.pixel(20, 0).a, 0);
            assert_eq!(close.pixel(0, 20).a, 0);
            assert_eq!(close.pixel(20, 20).a, 0);
            assert_eq!(close.pixel(10, 10).a, 255);

            // 98x30 rounded-right Start button: left edge opaque, right corners transparent
            let start = generate_sprite(scheme, LunaPart::StartButton, LunaPartState::Normal);
            assert_eq!(start.width, 98);
            assert_eq!(start.height, 30);
            assert_eq!(start.sizing_margins, Margins::new(6, 52, 13, 14));
            assert_eq!(start.pixel(0, 0).a, 255);
            assert_eq!(start.pixel(97, 0).a, 0);
            assert_eq!(start.pixel(97, 29).a, 0);

            // Explorer Common Tasks rounded-top headers
            let norm_head =
                generate_sprite(scheme, LunaPart::EbpNormalGroupHead, LunaPartState::Normal);
            assert_eq!(norm_head.sizing_margins, Margins::new(3, 106, 3, 1));
            assert_eq!(norm_head.pixel(0, 0).a, 0);
            assert_eq!(norm_head.pixel(norm_head.width - 1, 0).a, 0);
            assert_eq!(norm_head.pixel(norm_head.width / 2, 12).a, 255);

            let spec_head =
                generate_sprite(scheme, LunaPart::EbpSpecialGroupHead, LunaPartState::Normal);
            assert_eq!(spec_head.sizing_margins, Margins::new(3, 106, 3, 1));
            assert_eq!(spec_head.pixel(0, 0).a, 0);
            assert_eq!(spec_head.pixel(spec_head.width - 1, 0).a, 0);
        }

        // Verify 9-slice blitting produces non-zero stretched output with transparent corners
        let cap = generate_sprite(
            LunaColorScheme::Blue,
            LunaPart::WpCaption,
            LunaPartState::Normal,
        );
        let mut fb = vec![0u8; 200 * 30 * 4];
        cap.blit_nine_slice(&mut fb, 200, 30, 0, 0, 200, 30);
        // Corner (0, 0) remains transparent
        assert_eq!(fb[3], 0);
        // Center (100, 15) is filled opaque
        let center_idx = (15 * 200 + 100) * 4;
        assert_eq!(fb[center_idx + 3], 255);
        assert!(fb[center_idx + 2] > 150); // Strong Luna blue channel
    }

    #[test]
    fn test_luna_borders_rounded_corners_and_start_pill_alignment() {
        for &scheme in &LunaColorScheme::ALL {
            let m = LunaThemeMetrics::for_scheme(scheme);

            // 1. 4px left, right, and bottom borders: all 4 outer-to-inner pixels intact.
            assert_eq!(m.window.border_left, 4);
            assert_eq!(m.window.border_right, 4);
            assert_eq!(m.window.border_bottom, 4);

            let fl = generate_sprite(scheme, LunaPart::WpFrameLeft, LunaPartState::Normal);
            let fr = generate_sprite(scheme, LunaPart::WpFrameRight, LunaPartState::Normal);
            let fb_bot = generate_sprite(scheme, LunaPart::WpFrameBottom, LunaPartState::Normal);
            assert_eq!(fl.width, 4);
            assert_eq!(fr.width, 4);
            assert_eq!(fb_bot.height, 4);
            let outer_rgba = m.window.active_border_outer.to_rgba(255);
            let inner_rgba = m.window.active_border_inner.to_rgba(255);
            assert_eq!(fl.pixel(0, 10), outer_rgba, "{scheme:?} left outer border");
            assert_eq!(fl.pixel(3, 10), inner_rgba, "{scheme:?} left inner border");
            assert_eq!(fr.pixel(3, 10), outer_rgba, "{scheme:?} right outer border");
            assert_eq!(fr.pixel(0, 10), inner_rgba, "{scheme:?} right inner border");
            assert_eq!(fb_bot.pixel(16, 3), outer_rgba, "{scheme:?} bottom outer border");
            assert_eq!(fb_bot.pixel(16, 0), inner_rgba, "{scheme:?} bottom inner border");

            // 2. 6px rounded top corners on WpCaption: every opaque pixel adjacent to a
            // transparent corner pixel must carry the outer border color (zero gap on steep arcs).
            let cap = generate_sprite(scheme, LunaPart::WpCaption, LunaPartState::Normal);
            for y in 0..m.window.top_corner_radius {
                for x in 0..cap.width {
                    if cap.pixel(x, y).a == 0 {
                        continue;
                    }
                    let touches_transparent = (x > 0 && cap.pixel(x - 1, y).a == 0)
                        || (x + 1 < cap.width && cap.pixel(x + 1, y).a == 0)
                        || (y > 0 && cap.pixel(x, y - 1).a == 0);
                    if touches_transparent {
                        assert_eq!(
                            cap.pixel(x, y),
                            outer_rgba,
                            "{scheme:?} WpCaption rounded-corner outline gap at ({x}, {y})"
                        );
                    }
                }
            }

            // 3. "start" pill text alignment (x, y, drop shadow) fits cleanly inside 98x30 pill.
            let (fx, fy, fw, fh) = m.start_button.flag_rect();
            let (tx, ty) = m.start_button.text_pos();
            assert_eq!(m.start_button.label, "start");
            assert!(tx >= fx + fw + 4, "{scheme:?} start text must clear flag");
            assert!(
                tx + (m.start_button.text_shadow.offset_x as u32)
                    < m.start_button.width - m.start_button.right_corner_radius,
                "{scheme:?} start text + shadow must clear rounded right edge"
            );
            assert!(
                ty + 18 + (m.start_button.text_shadow.offset_y as u32) <= m.start_button.height,
                "{scheme:?} start text + shadow must not clip at bottom"
            );
            assert!(fy + fh < m.start_button.height);

            // Start pill right curve has unbroken bevel along its boundary.
            let start_sp = generate_sprite(scheme, LunaPart::StartButton, LunaPartState::Normal);
            assert_eq!(
                start_sp.pixel(m.start_button.width - 1, m.start_button.height / 2),
                m.start_button.bottom_bevel.to_rgba(255)
            );
        }
    }
}
