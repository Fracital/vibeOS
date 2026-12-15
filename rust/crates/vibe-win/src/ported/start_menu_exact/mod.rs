#![forbid(unsafe_code)]

//! 1:1 authentic Windows Start Menu geometry, Classic 21px vertical left branding
//! banner, exact `Marlett.ttf` `0x34` submenu triangles, and `DT_VCENTER` Start
//! button text alignment across Classic, XP Luna, Win 7 Aero, Win 10, and Win 11.
//!
//! PORT-REF: explorer.exe:startmnu.cpp:StartMenuHost_Create
//! PORT-REF: explorer.exe:tray.cpp:CTray::_CreateStartButton
//! PORT-REF: explorer.exe:desktop2/sfthost.cpp:SFTBarHost::_CreateMarlett
//! PORT-REF: browseui.dll:menubar.cpp:CMenuDeskBar::SetBitmap

extern crate alloc;

pub mod animations;
pub mod banner;
pub mod metrics;
pub mod profile_menu;
pub mod search;

pub use animations::{
    ease_cubic_out, ease_fluent_decelerate, ease_win11_spring_out,
    render_animated_start_menu_rgba32, StartMenuAnimFrame, StartMenuAnimState,
    StartMenuAnimTimings, StartMenuDesignSpec, StartMenuEra,
};

pub use banner::{
    measure_banner_text_span_px, render_vertical_banner_rgba32, render_vertical_banner_to_vec,
    BannerTextSegment, ClassicBannerSpec, ClassicEdition, BANNER_BOTTOM_PADDING,
    CLASSIC_BEVEL_WIDTH, SIDEBAR_WIDTH,
};
pub use metrics::{
    compute_classic_start_menu_layout, compute_classic_submenu_layout, compute_start_button_layout,
    compute_start_menu_layout, marlett_arrow_row_width, marlett_submenu_arrow_rect,
    render_marlett_arrow_0x34_rgba32, vcenter_y, ChromeLabelTypography, StartButtonLayout, StartEra,
    StartMenuItemSpec, StartMenuLayout, StartMenuRowLayout, CLASSIC_DEFAULT_ITEMS,
    CLASSIC_DEFAULT_MENU_WIDTH, CLASSIC_SEPARATOR_HEIGHT, CLASSIC_START_BTN_HEIGHT,
    CLASSIC_START_BTN_TOP_OFFSET, CLASSIC_START_BTN_WIDTH, CLASSIC_START_BTN_X,
    CLASSIC_START_FLAG_SIZE, CLASSIC_SUBMENU_ROW_HEIGHT, CLASSIC_TASKBAR_HEIGHT,
    CLASSIC_TOP_ROW_HEIGHT, MARLETT_ARROW_0X34, MARLETT_ARROW_HEIGHT, MARLETT_ARROW_RIGHT_INSET,
    MARLETT_ARROW_WIDTH, MARLETT_SUBMENU_GLYPH_CODE, WIN10_MENU_HEIGHT, WIN10_MENU_WIDTH,
    WIN10_START_BTN_HEIGHT, WIN10_START_BTN_WIDTH, WIN10_START_LOGO_SIZE, WIN10_TASKBAR_HEIGHT,
    WIN11_MENU_BOTTOM_GAP, WIN11_MENU_CORNER_RADIUS, WIN11_MENU_HEIGHT, WIN11_MENU_WIDTH,
    WIN11_START_BTN_SIZE, WIN11_START_LOGO_SIZE, WIN11_TASKBAR_HEIGHT, WIN7_AERO_AVATAR_SIZE,
    WIN7_AERO_AVATAR_TOP_OVERHANG, WIN7_AERO_FRAME_PADDING, WIN7_AERO_LEFT_COL_WIDTH,
    WIN7_AERO_MENU_WIDTH, WIN7_AERO_RIGHT_COL_WIDTH, WIN7_START_ORB_HEIGHT,
    WIN7_START_ORB_TOP_OVERHANG, WIN7_START_ORB_WIDTH, WIN7_SUPERBAR_HEIGHT, XP_LUNA_AVATAR_SIZE,
    XP_LUNA_CAPTION_FONT_PT, XP_LUNA_CAPTION_FONT_PX, XP_LUNA_CAPTION_SHADOW,
    XP_LUNA_FOOTER_HEIGHT, XP_LUNA_HEADER_HEIGHT, XP_LUNA_MENU_WIDTH, XP_LUNA_START_BTN_FONT_PX,
    XP_LUNA_START_BTN_HEIGHT, XP_LUNA_START_BTN_SHADOW, XP_LUNA_START_BTN_WIDTH,
    XP_LUNA_START_FLAG_SIZE, XP_LUNA_TASKBAR_HEIGHT,
};

pub use search::{
    default_all_programs_tree, default_start_catalog, rank_catalog_match, rank_item_fields,
    AllProgramsFolder, AllProgramsNavigator, SearchMatchRank, StartCatalogEntry, StartCatalogKind,
    StartMenuLaunchEvent, StartMenuSearchController, StartMenuSearchResult, StartSearchEra,
    SubmenuItem,
};

/// Integer axis-aligned screen rectangle in logical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const ZERO: Self = Self::new(0, 0, 0, 0);

    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }
}

/// Straight-alpha RGBA8 sRGB color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    fn pixel_at(buf: &[u8], stride_px: u32, x: u32, y: u32) -> Rgba {
        let idx = ((y * stride_px + x) * 4) as usize;
        Rgba::new(buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3])
    }

    #[test]
    fn classic_banner_21px_wide_non_blank_with_rotated_white_text_for_all_editions() {
        let banner_h = 240u32;
        assert_eq!(SIDEBAR_WIDTH, 21);

        for edition in ClassicEdition::ALL {
            let spec = edition.banner_spec();
            assert_eq!(spec.width, 21);
            assert_eq!(spec.text_color, Rgba::WHITE);

            let buf = render_vertical_banner_to_vec(banner_h, edition);
            assert_eq!(buf.len(), (SIDEBAR_WIDTH * banner_h * 4) as usize);

            // Top row left corner pixel (x=0, y=0) matches top_color; bottom-left matches bottom_color.
            assert_eq!(pixel_at(&buf, SIDEBAR_WIDTH, 0, 0), spec.top_color);
            assert_eq!(
                pixel_at(&buf, SIDEBAR_WIDTH, 0, banner_h - 1),
                spec.bottom_color
            );

            let mut white_text_pixels = 0usize;
            let mut bg_pixels = 0usize;
            for y in 0..banner_h {
                let expected_bg = spec.sample_background(y, banner_h);
                for x in 0..SIDEBAR_WIDTH {
                    let px = pixel_at(&buf, SIDEBAR_WIDTH, x, y);
                    assert_eq!(px.a, 255);
                    if px == Rgba::WHITE {
                        white_text_pixels += 1;
                    } else if px == expected_bg {
                        bg_pixels += 1;
                    }
                }
            }

            assert!(
                white_text_pixels >= 80,
                "{edition:?}: expected rotated white text pixels, got {white_text_pixels}"
            );
            assert!(
                bg_pixels > white_text_pixels,
                "{edition:?}: expected colored background around text"
            );

            // Gradient editions must vary vertically from top to bottom.
            if spec.has_gradient() {
                assert_ne!(
                    pixel_at(&buf, SIDEBAR_WIDTH, 0, 0),
                    pixel_at(&buf, SIDEBAR_WIDTH, 0, banner_h - 1),
                    "{edition:?}: gradient banner must transition top-to-bottom"
                );
            }
        }

        // Exact Win95 weight split: "Windows " bold + "95" regular on solid #808080.
        let win95 = ClassicEdition::Win95.banner_spec();
        assert_eq!(win95.full_label, "Windows 95");
        assert_eq!(win95.top_color, Rgba::from_hex(0x808080));
        assert_eq!(win95.bottom_color, Rgba::from_hex(0x808080));
        assert_eq!(win95.segments.len(), 2);
        assert!(win95.segments[0].bold);
        assert_eq!(win95.segments[1].text, "95");
        assert!(!win95.segments[1].bold);

        // Exact Win98, WinMe, WinNt4, Win2000 colors and labels.
        let win98 = ClassicEdition::Win98.banner_spec();
        assert_eq!(win98.full_label, "Windows 98");
        assert_eq!(win98.top_color, Rgba::from_hex(0x000080));
        assert_eq!(win98.bottom_color, Rgba::from_hex(0x1084D0));

        let winme = ClassicEdition::WinMe.banner_spec();
        assert_eq!(winme.full_label, "Windows Me");
        assert_eq!(winme.top_color, Rgba::from_hex(0x000080));
        assert_eq!(winme.bottom_color, Rgba::from_hex(0x1084D0));

        let winnt4 = ClassicEdition::WinNt4.banner_spec();
        assert_eq!(winnt4.full_label, "Windows NT Workstation");
        assert_eq!(winnt4.top_color, Rgba::from_hex(0x808080));
        assert_eq!(winnt4.bottom_color, Rgba::from_hex(0x808080));

        let win2k = ClassicEdition::Win2000.banner_spec();
        assert_eq!(win2k.full_label, "Windows 2000 Professional");
        assert_eq!(win2k.top_color, Rgba::from_hex(0x0A246A));
        assert_eq!(win2k.bottom_color, Rgba::from_hex(0xA6CAF0));
    }

    #[test]
    fn marlett_0x34_arrow_is_exact_4x7_symmetric_triangle_and_vertically_centered() {
        assert_eq!(MARLETT_SUBMENU_GLYPH_CODE, 0x34);
        assert_eq!(MARLETT_ARROW_WIDTH, 4);
        assert_eq!(MARLETT_ARROW_HEIGHT, 7);
        assert_eq!(MARLETT_ARROW_0X34.len(), 7);

        // Exact widths: 1, 2, 3, 4, 3, 2, 1.
        assert_eq!(marlett_arrow_row_width(0), 1);
        assert_eq!(marlett_arrow_row_width(1), 2);
        assert_eq!(marlett_arrow_row_width(2), 3);
        assert_eq!(marlett_arrow_row_width(3), 4);
        assert_eq!(marlett_arrow_row_width(4), 3);
        assert_eq!(marlett_arrow_row_width(5), 2);
        assert_eq!(marlett_arrow_row_width(6), 1);

        // Strict vertical symmetry around row 3.
        for i in 0..3 {
            assert_eq!(MARLETT_ARROW_0X34[i], MARLETT_ARROW_0X34[6 - i]);
        }

        // Verify placement and framebuffer rasterization in both 32px top-level and 20px submenu rows.
        for row_h in [CLASSIC_TOP_ROW_HEIGHT, CLASSIC_SUBMENU_ROW_HEIGHT] {
            let row = Rect::new(24, 100, 169, row_h);
            let arrow = marlett_submenu_arrow_rect(row);
            assert_eq!(arrow.w, 4);
            assert_eq!(arrow.h, 7);
            assert_eq!(arrow.x, row.right() - 10);
            assert_eq!(arrow.y, row.y + (row.h - 7) / 2);

            let top_gap = arrow.y - row.y;
            let bottom_gap = row.bottom() - arrow.bottom();
            assert!(
                (top_gap - bottom_gap).abs() <= 1,
                "arrow must be vertically centered in row_h={row_h}: top_gap={top_gap}, bottom_gap={bottom_gap}"
            );

            let mut fb = vec![0u8; 256 * 256 * 4];
            let drawn = render_marlett_arrow_0x34_rgba32(&mut fb, 256, 256, row, Rgba::BLACK);
            assert_eq!(drawn, arrow);

            // Total lit pixels in 4x7 triangle = 1 + 2 + 3 + 4 + 3 + 2 + 1 = 16.
            let mut lit = 0usize;
            for dy in 0..7 {
                let mut row_lit = 0u32;
                for dx in 0..4 {
                    if pixel_at(&fb, 256, (arrow.x + dx) as u32, (arrow.y + dy) as u32)
                        == Rgba::BLACK
                    {
                        lit += 1;
                        row_lit += 1;
                    }
                }
                assert_eq!(row_lit, marlett_arrow_row_width(dy as usize));
            }
            assert_eq!(lit, 16);
        }
    }

    #[test]
    fn start_button_text_y_is_strictly_vertically_centered_classic_and_xp() {
        let tb_y = 740;
        let viewport_w = 1024;

        let classic_eras = [
            StartEra::Win95,
            StartEra::Win98,
            StartEra::WinMe,
            StartEra::WinNt4,
            StartEra::Win2000,
        ];

        for era in classic_eras {
            for text_h in 10..=16 {
                let btn = compute_start_button_layout(era, tb_y, viewport_w, text_h);
                assert_eq!(btn.button_rect, Rect::new(2, tb_y + 3, 54, 22));
                assert_eq!(
                    btn.icon_rect,
                    Rect::new(btn.button_rect.x + 4, btn.button_rect.y + 3, 16, 16)
                );
                assert_eq!(btn.label, "Start");
                assert!(btn.bold);
                assert!(!btn.italic);

                let text = btn.text_rect.expect("Classic Start button has text");
                assert_eq!(text.y, btn.button_rect.y + (22 - text_h) / 2);

                let top_pad = text.y - btn.button_rect.y;
                let bottom_pad = btn.button_rect.bottom() - text.bottom();
                assert!(
                    (top_pad - bottom_pad).abs() <= 1,
                    "{era:?} text_h={text_h}: vertical center drift > 1px (top={top_pad}, bottom={bottom_pad})"
                );
            }
        }

        // XP Luna: 97x30 curved button, 18x18 flag, italic bold "start".
        for text_h in 12..=18 {
            let xp = compute_start_button_layout(StartEra::WinXpLuna, 738, viewport_w, text_h);
            assert_eq!(xp.button_rect, Rect::new(0, 738, 97, 30));
            assert_eq!(xp.icon_rect.w, 18);
            assert_eq!(xp.icon_rect.h, 18);
            assert_eq!(xp.label, "start");
            assert!(xp.bold);
            assert!(xp.italic);

            let text = xp.text_rect.expect("XP Luna Start button has text");
            assert_eq!(text.y, xp.button_rect.y + (30 - text_h) / 2);

            let top_pad = text.y - xp.button_rect.y;
            let bottom_pad = xp.button_rect.bottom() - text.bottom();
            assert!(
                (top_pad - bottom_pad).abs() <= 1,
                "WinXpLuna text_h={text_h}: vertical center drift > 1px (top={top_pad}, bottom={bottom_pad})"
            );
        }

        // Win 7 Aero: 54x40 Start Orb on 40px Superbar with 7px top overhang.
        let win7 = compute_start_button_layout(StartEra::Win7Aero, 728, viewport_w, 0);
        assert_eq!(win7.button_rect, Rect::new(0, 728, 54, 40));
        assert_eq!(win7.top_overhang_px, 7);
        assert_eq!(win7.icon_rect.y, 728 - 7);
        assert!(win7.text_rect.is_none());
    }

    #[test]
    fn start_menu_layouts_match_all_windows_eras() {
        // Classic: 21px banner inside 3px bevel + 32px top rows + 20px submenu rows + Marlett arrows.
        let classic = compute_start_menu_layout(
            StartEra::Win98,
            1024,
            740,
            &CLASSIC_DEFAULT_ITEMS,
        );
        let banner = classic.banner_rect.expect("Classic menu has 21px banner");
        assert_eq!(banner.w, 21);
        assert_eq!(banner.x, classic.menu_rect.x + 3);
        assert_eq!(banner.y, classic.menu_rect.y + 3);
        assert_eq!(banner.h, classic.menu_rect.h - 6);
        assert_eq!(classic.rows[0].rect.h, 32);
        assert!(classic.rows[0].submenu_arrow.is_some());
        assert!(classic.rows[4].submenu_arrow.is_none());

        let submenu_items = [
            StartMenuItemSpec::item("Accessories", true),
            StartMenuItemSpec::item("MS-DOS Prompt", false),
        ];
        let sub = compute_classic_submenu_layout(
            ClassicEdition::Win98,
            classic.rows[0].rect,
            &submenu_items,
            150,
        );
        assert!(sub.banner_rect.is_none());
        assert_eq!(sub.rows[0].rect.h, 20);
        assert!(sub.rows[0].is_submenu_row);
        assert_eq!(
            sub.rows[0].submenu_arrow,
            Some(marlett_submenu_arrow_rect(sub.rows[0].rect))
        );

        // XP Luna: 380px 2-column with header and footer.
        let xp = compute_start_menu_layout(StartEra::WinXpLuna, 1024, 738, &CLASSIC_DEFAULT_ITEMS);
        assert_eq!(xp.menu_rect.w, 380);
        assert!(xp.header_rect.is_some());
        assert!(xp.footer_rect.is_some());
        assert!(xp.right_column_rect.is_some());

        // Win 7 Aero: 405px 2-column with 56x56 top-right avatar overlapping top edge by 16px,
        // search box, and Shut down split button.
        let win7 =
            compute_start_menu_layout(StartEra::Win7Aero, 1024, 728, &CLASSIC_DEFAULT_ITEMS);
        assert_eq!(win7.menu_rect.w, 405);
        assert!(win7.right_column_rect.is_some());
        let avatar = win7.avatar_rect.expect("Win 7 has 56x56 avatar");
        assert_eq!(avatar.w, 56);
        assert_eq!(avatar.h, 56);
        assert_eq!(win7.avatar_overhang_px, 16);
        assert_eq!(avatar.y, win7.menu_rect.y - 16);
        assert!(win7.search_box_rect.is_some());
        assert!(win7.shutdown_split_button_rect.is_some());
        assert!(win7.shutdown_split_arrow_rect.is_some());

        // Win 10 and Win 11 layouts.
        let win10 = compute_start_menu_layout(StartEra::Win10, 1280, 720, &CLASSIC_DEFAULT_ITEMS);
        assert_eq!(win10.menu_rect.w, WIN10_MENU_WIDTH);
        assert!(win10.right_column_rect.is_some());

        let win11 = compute_start_menu_layout(StartEra::Win11, 1280, 720, &[]);
        assert_eq!(win11.corner_radius_px, 8);
        assert_eq!(win11.menu_rect.x, (1280 - WIN11_MENU_WIDTH) / 2);
        assert_eq!(
            win11.menu_rect.bottom(),
            720 - WIN11_MENU_BOTTOM_GAP
        );
    }

    #[test]
    fn host_truetype_renderer_routes_all_start_menu_text_and_darcy_reed_headers() {
        use std::cell::RefCell;

        thread_local! {
            static CAPTURED_TEXTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
        }

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            color: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            CAPTURED_TEXTS.with(|c| c.borrow_mut().push(String::from(text)));
            if x >= 0 && y >= 0 && stride_px > 0 {
                let idx = (y as usize * stride_px + x as usize) * 4;
                if idx + 4 <= buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&color);
                }
            }
        }

        fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
            (text.len() as i32) * 7
        }

        CAPTURED_TEXTS.with(|c| c.borrow_mut().clear());
        let _guard = crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);

        // 1. Classic vertical banner routes through draw_text_rgba32 when host TTF is active.
        let banner = render_vertical_banner_to_vec(240, ClassicEdition::Win98);
        assert_eq!(banner.len(), (SIDEBAR_WIDTH * 240 * 4) as usize);
        CAPTURED_TEXTS.with(|c| {
            let texts = c.borrow();
            assert!(
                texts.iter().any(|t| t.contains("Windows")),
                "expected Classic banner text to route through host draw_text_rgba32"
            );
        });

        // 2. Animated Start Menus across eras route through draw_text_rgba32 and render Darcy Reed.
        let mut fb = vec![0u8; 800 * 700 * 4];
        for era in [
            StartMenuEra::WinXpLuna,
            StartMenuEra::Win7Aero,
            StartMenuEra::Win81Metro,
            StartMenuEra::Win10Fluent,
            StartMenuEra::Win11Mica,
        ] {
            CAPTURED_TEXTS.with(|c| c.borrow_mut().clear());
            let mut anim = StartMenuAnimState::new(era);
            anim.open();
            anim.tick(600.0);
            let rendered = render_animated_start_menu_rgba32(&anim, 800, 700);
            assert_eq!(rendered.len(), 800 * 700 * 4);
            CAPTURED_TEXTS.with(|c| {
                let texts = c.borrow();
                assert!(!texts.is_empty(), "{era:?}: expected host text draws");
                assert!(
                    !texts.iter().any(|t| t == "Administrator" || t == "vida"),
                    "{era:?}: stale username found in rendered text: {texts:?}"
                );
                if era != StartMenuEra::Win10Fluent {
                    assert!(
                        texts.iter().any(|t| t == "Darcy Reed"),
                        "{era:?}: expected Darcy Reed header text, got {texts:?}"
                    );
                }
            });
        }

        // 3. Profile flyout routes through draw_text_rgba32 with Darcy Reed and actions.
        CAPTURED_TEXTS.with(|c| c.borrow_mut().clear());
        let mut prof = profile_menu::ProfileMenuState::new(profile_menu::ProfileMenuEra::Win11Mica);
        prof.open_menu();
        let prof_layout = profile_menu::compute_profile_menu_layout(
            profile_menu::ProfileMenuEra::Win11Mica,
            Rect::new(24, 620, 180, 40),
            800,
            700,
        );
        profile_menu::render_profile_menu_rgba32(&mut fb, 800, 700, &prof_layout, &prof);
        CAPTURED_TEXTS.with(|c| {
            let texts = c.borrow();
            assert!(texts.iter().any(|t| t == "Darcy Reed"));
            assert!(texts.iter().any(|t| t == "Change account settings"));
            assert!(texts.iter().any(|t| t == "Lock"));
            assert!(texts.iter().any(|t| t == "Sign out"));
        });
    }
}
