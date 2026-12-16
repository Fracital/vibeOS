#![forbid(unsafe_code)]

//! 1:1 per-edition port of Windows Display Properties (`desk.cpl`) and
//! Personalization (Win 95 through Win 11), grounded in Microsoft NT 5.1
//! (`shell/cpls/desknt5/` and `shell/themes/themeui/`).
//!
//! PORT-REF: desk.cpl:desknt5/desk.rc:DLG_BACKGROUND
//! PORT-REF: desk.cpl:desknt5/desk.rc:IDS_TAB_THEMES
//! PORT-REF: desk.cpl:desknt5/backdlg.cpp:BackgroundDlgProc
//! PORT-REF: themeui.dll:themeui/themepg.cpp:CThemePage
//! PORT-REF: themeui.dll:themeui/baseappearpg.cpp:CBaseAppearancePage
//! PORT-REF: themeui.dll:themeui/screensaverpg.cpp:CScreenSaverPg
//! PORT-REF: themeui.dll:themeui/settingspg.cpp:CDisplaySettingsPage
//! PORT-REF: themeui.dll:themeui/previewth.cpp:CThemePreview
//! PORT-REF: themeui.dll:themeui/previewsm.cpp:CSystemMetricsPreview

pub mod render;
pub mod state;

pub use render::{
    compute_hit_regions, emit_draw_calls, render_display_personalization_rgba32, DrawCall,
    TextAlign, COLOR_AERO_BORDER, COLOR_AERO_HEADING, COLOR_AERO_LINK, COLOR_AERO_PANE_BOTTOM,
    COLOR_AERO_PANE_TOP, COLOR_AERO_SELECTED_BG, COLOR_AERO_SELECTED_BORDER, COLOR_BLACK,
    COLOR_CLASSIC_FACE, COLOR_CLASSIC_SELECTION, COLOR_WHITE, COLOR_XP_FACE, COLOR_XP_SELECTION,
    COLOR_XP_TAB_ACCENT,
};
pub use state::{
    AeroBottomLink, AeroGlassColorSpec, AeroSubPage, AeroTaskLink, AeroThemeSpec,
    ClassicThemePreset, ColorQuality, ColorSchemeSpec, DisplayChangeAction, DisplayEdition,
    DisplayPersonalizationState, DisplayResolution, DisplaySettingsSnapshot, DisplayTab,
    FluentAccentSwatch, FluentAppMode, FluentNavSection, FluentWallpaperFit, HitRegion, HitTarget,
    ModernSettingsCategory, ScreenSaverKind, WallpaperPattern, WallpaperPosition, WallpaperSpec,
    AERO_GLASS_COLORS, AERO_THEMES, CLASSIC_THEMES, COLOR_SCHEMES, FLUENT_ACCENT_SWATCHES,
    FLUENT_RECENT_WALLPAPERS, STANDARD_RESOLUTIONS, WALLPAPERS,
};

/// Axis-aligned integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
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

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }
}

/// Straight-alpha 8-bit sRGB RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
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

    pub const fn lerp(self, other: Rgba, t: u8) -> Rgba {
        let inv = 255 - t as u32;
        let tf = t as u32;
        Rgba {
            r: ((self.r as u32 * inv + other.r as u32 * tf) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tf) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tf) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tf) / 255) as u8,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn click_target(
        state: &mut DisplayPersonalizationState,
        w: i32,
        h: i32,
        target: HitTarget,
    ) -> DisplayChangeAction {
        let hits = compute_hit_regions(state, w, h);
        let region = hits
            .iter()
            .rev()
            .find(|r| r.target == target)
            .expect("expected hit region to exist");
        let cx = region.rect.x + region.rect.w / 2;
        let cy = region.rect.y + region.rect.h / 2;
        state.handle_click(cx, cy, w, h)
    }

    #[test]
    fn classic_and_xp_five_tabs_and_apply_ok_cancel() {
        for edition in [
            DisplayEdition::Win95,
            DisplayEdition::Win98,
            DisplayEdition::WinMe,
            DisplayEdition::WinNt4,
            DisplayEdition::Win2000,
            DisplayEdition::WinXp,
        ] {
            let mut st = DisplayPersonalizationState::new(edition);
            assert!(st.edition.is_classic_property_sheet());
            assert_eq!(st.edition.window_title(), "Display Properties");
            assert_eq!(st.active_tab, DisplayTab::Themes);
            assert!(!st.dirty);

            // Switch through all 5 tabs via click hit regions.
            for tab in DisplayTab::ALL {
                let act = click_target(&mut st, 420, 440, HitTarget::Tab(tab));
                assert_eq!(act, DisplayChangeAction::None);
                assert_eq!(st.active_tab, tab);
            }

            // Desktop tab: change wallpaper and position, then Apply.
            st.set_tab(DisplayTab::Desktop);
            click_target(&mut st, 420, 440, HitTarget::WallpaperItem(3));
            click_target(
                &mut st,
                420,
                440,
                HitTarget::WallpaperPos(WallpaperPosition::Tile),
            );
            assert!(st.dirty);
            assert_eq!(st.current_wallpaper().id, "bliss");
            assert_eq!(st.draft.wallpaper_position, WallpaperPosition::Tile);

            let apply_act = click_target(&mut st, 420, 440, HitTarget::ButtonApply);
            match apply_act {
                DisplayChangeAction::Apply(snap) => {
                    assert_eq!(snap.wallpaper_index, 3);
                    assert_eq!(snap.wallpaper_position, WallpaperPosition::Tile);
                }
                other => panic!("expected Apply, got {other:?}"),
            }
            assert!(!st.dirty);

            // Make another edit and Cancel: draft reverts to committed.
            click_target(&mut st, 420, 440, HitTarget::WallpaperItem(7));
            assert!(st.dirty);
            let cancel_act = click_target(&mut st, 420, 440, HitTarget::ButtonCancel);
            assert_eq!(cancel_act, DisplayChangeAction::Cancel);
            assert!(!st.dirty);
            assert_eq!(st.draft.wallpaper_index, 3);

            // Edit and click OK: returns ApplyAndClose.
            click_target(&mut st, 420, 440, HitTarget::WallpaperItem(1));
            let ok_act = click_target(&mut st, 420, 440, HitTarget::ButtonOk);
            match ok_act {
                DisplayChangeAction::ApplyAndClose(snap) => {
                    assert_eq!(snap.wallpaper_index, 1);
                }
                other => panic!("expected ApplyAndClose, got {other:?}"),
            }
        }
    }

    #[test]
    fn settings_tab_resolution_slider_and_color_quality_dropdown() {
        let mut st = DisplayPersonalizationState::new(DisplayEdition::WinXp);
        st.set_tab(DisplayTab::Settings);

        let expected = [
            (640, 480),
            (800, 600),
            (1024, 768),
            (1280, 800),
            (1280, 1024),
            (1440, 900),
            (1920, 1080),
        ];
        assert_eq!(STANDARD_RESOLUTIONS.len(), expected.len());

        for (idx, (ew, eh)) in expected.iter().enumerate() {
            click_target(&mut st, 440, 440, HitTarget::ResolutionTick(idx));
            let res = st.current_resolution();
            assert_eq!((res.width, res.height), (*ew, *eh));
        }

        // Open color quality dropdown and select High Color (16 bit).
        click_target(&mut st, 440, 440, HitTarget::ColorQualityToggle);
        assert!(st.color_dropdown_open);
        click_target(
            &mut st,
            440,
            440,
            HitTarget::ColorQualityOption(ColorQuality::HighColor16),
        );
        assert!(!st.color_dropdown_open);
        assert_eq!(st.draft.color_quality, ColorQuality::HighColor16);
        assert_eq!(st.draft.color_quality.bits_per_pixel(), 16);

        // Keyboard left arrow decrements resolution on Settings tab.
        let prev_idx = st.draft.resolution_index;
        st.handle_key_down(0x25);
        assert_eq!(st.draft.resolution_index, prev_idx - 1);
    }

    #[test]
    fn win7_and_win81_aero_personalization_gallery_and_glass_swatches() {
        for edition in [DisplayEdition::Win7, DisplayEdition::Win81] {
            let mut st = DisplayPersonalizationState::new(edition);
            assert!(st.edition.is_aero_personalization());
            assert_eq!(st.edition.window_title(), "Personalization");
            assert_eq!(AERO_THEMES.len(), 7);

            // Click task pane link.
            let task_act = click_target(
                &mut st,
                720,
                500,
                HitTarget::AeroTask(AeroTaskLink::ChangeDesktopIcons),
            );
            assert_eq!(
                task_act,
                DisplayChangeAction::OpenSubDialog("Change desktop icons")
            );

            // Select "Landscapes" theme card (index 3) and verify immediate apply.
            let theme_act = click_target(&mut st, 720, 500, HitTarget::AeroThemeCard(3));
            assert!(matches!(theme_act, DisplayChangeAction::Apply(_)));
            assert_eq!(st.current_aero_theme().name, "Landscapes");

            // Pick Aero Glass swatch 6 (Ruby).
            let sw_act = click_target(&mut st, 720, 500, HitTarget::AeroGlassSwatch(6));
            assert!(matches!(sw_act, DisplayChangeAction::Apply(_)));
            assert_eq!(st.current_aero_glass_color().name, "Ruby");

            // Click bottom live links.
            let bg_act = click_target(
                &mut st,
                720,
                500,
                HitTarget::AeroBottom(AeroBottomLink::WindowColor),
            );
            assert_eq!(bg_act, DisplayChangeAction::None);
            assert_eq!(st.aero_subpage, AeroSubPage::WindowColor);

            let snd_act = click_target(
                &mut st,
                720,
                500,
                HitTarget::AeroBottom(AeroBottomLink::Sounds),
            );
            assert_eq!(snd_act, DisplayChangeAction::OpenSubDialog("mmsys.cpl"));
        }
    }

    #[test]
    fn win10_and_win11_fluent_settings_personalization() {
        for edition in [DisplayEdition::Win10, DisplayEdition::Win11] {
            let mut st = DisplayPersonalizationState::new(edition);
            assert!(st.edition.is_fluent_settings());
            assert_eq!(st.edition.window_title(), "Settings");

            // Switch across all 7 Fluent nav items.
            for section in FluentNavSection::ALL {
                click_target(&mut st, 720, 500, HitTarget::FluentNav(section));
                assert_eq!(st.fluent_section, section);
            }

            // Toggle Dark / Light mode.
            let dark_act = click_target(
                &mut st,
                720,
                500,
                HitTarget::FluentModeToggle(FluentAppMode::Dark),
            );
            assert_eq!(st.draft.fluent_mode, FluentAppMode::Dark);
            let _ = dark_act;

            let light_act = click_target(
                &mut st,
                720,
                500,
                HitTarget::FluentModeToggle(FluentAppMode::Light),
            );
            assert_eq!(st.draft.fluent_mode, FluentAppMode::Light);
            assert!(matches!(light_act, DisplayChangeAction::Apply(_)));

            // Pick accent swatch 7 (Red) and wallpaper thumbnail 3 (Bliss).
            let acc_act = click_target(&mut st, 720, 500, HitTarget::FluentAccent(7));
            assert!(matches!(acc_act, DisplayChangeAction::Apply(_)));
            assert_eq!(st.current_fluent_accent().name, "Red");

            let wp_act = click_target(&mut st, 720, 500, HitTarget::FluentWallpaperThumb(3));
            assert!(matches!(wp_act, DisplayChangeAction::Apply(_)));
            assert_eq!(st.draft.wallpaper_index, 3);
        }
    }

    #[test]
    fn rgba32_renderer_produces_distinct_frames_for_all_editions_and_modes() {
        for edition in DisplayEdition::ALL {
            let st = DisplayPersonalizationState::new(edition);
            let buf = render_display_personalization_rgba32(&st, 640, 460);
            assert_eq!(buf.len(), 640 * 460 * 4);
            assert!(buf.iter().any(|&b| b != 0));
        }

        // Zero-size safety check.
        let st = DisplayPersonalizationState::new(DisplayEdition::WinXp);
        assert!(render_display_personalization_rgba32(&st, 0, 0).is_empty());

        // Wallpaper position Center vs Tile vs Stretch produces distinct pixels on Desktop tab.
        let mut xp = DisplayPersonalizationState::new(DisplayEdition::WinXp);
        xp.set_tab(DisplayTab::Desktop);
        xp.select_wallpaper(3);
        xp.set_wallpaper_position(WallpaperPosition::Center);
        let center_px = render_display_personalization_rgba32(&xp, 420, 440);
        xp.set_wallpaper_position(WallpaperPosition::Tile);
        let tile_px = render_display_personalization_rgba32(&xp, 420, 440);
        xp.set_wallpaper_position(WallpaperPosition::Stretch);
        let stretch_px = render_display_personalization_rgba32(&xp, 420, 440);
        assert_ne!(center_px, tile_px);
        assert_ne!(tile_px, stretch_px);

        // Win11 Light vs Dark mode produces distinct frames.
        let mut w11 = DisplayPersonalizationState::new(DisplayEdition::Win11);
        w11.set_fluent_mode(FluentAppMode::Light);
        let light_px = render_display_personalization_rgba32(&w11, 720, 500);
        w11.set_fluent_mode(FluentAppMode::Dark);
        let dark_px = render_display_personalization_rgba32(&w11, 720, 500);
        assert_ne!(light_px, dark_px);
    }

    #[test]
    fn win10_and_win11_settings_categories_and_fit_dropdown_integration() {
        // Win 11: verify all 11 authentic Settings categories and Fit dropdown.
        let mut w11 = DisplayPersonalizationState::new(DisplayEdition::Win11);
        assert_eq!(
            w11.settings_category,
            ModernSettingsCategory::Personalization
        );
        assert_eq!(w11.draft.fluent_wallpaper_fit, FluentWallpaperFit::Fill);

        // Open Fit dropdown and pick Tile, then Center.
        click_target(&mut w11, 720, 500, HitTarget::FluentFitToggle);
        assert!(w11.fit_dropdown_open);
        let fit_act = click_target(
            &mut w11,
            720,
            500,
            HitTarget::FluentFitOption(FluentWallpaperFit::Tile),
        );
        assert!(matches!(fit_act, DisplayChangeAction::Apply(_)));
        assert!(!w11.fit_dropdown_open);
        assert_eq!(w11.draft.fluent_wallpaper_fit, FluentWallpaperFit::Tile);
        assert_eq!(w11.draft.wallpaper_position, WallpaperPosition::Tile);

        // Verify all 5 recent wallpaper thumbnails are clickable and reflect MRU selection.
        assert_eq!(w11.recent_wallpapers[0], 6); // Win11 default Bloom first
        assert!(!w11.recent_wallpapers.contains(&1), "invented Clouds must not appear in recent images");
        for &wp_idx in &FLUENT_RECENT_WALLPAPERS {
            let act = click_target(&mut w11, 720, 500, HitTarget::FluentWallpaperThumb(wp_idx));
            assert_eq!(w11.draft.wallpaper_index, wp_idx);
            assert_eq!(w11.recent_wallpapers[0], wp_idx);
            let _ = act;
        }

        // Navigate to System and Windows Update via PE-reassembled Win11SettingsRecomp.
        let pers_px = render_display_personalization_rgba32(&w11, 760, 520);
        click_target(
            &mut w11,
            760,
            520,
            HitTarget::FluentSettingsCategory(ModernSettingsCategory::System),
        );
        assert_eq!(w11.settings_category, ModernSettingsCategory::System);
        let sys_px = render_display_personalization_rgba32(&w11, 760, 520);
        assert_ne!(pers_px, sys_px);

        w11.set_settings_category(ModernSettingsCategory::WindowsUpdate);
        let upd_px = render_display_personalization_rgba32(&w11, 760, 520);
        assert_ne!(sys_px, upd_px);

        // Win 10: verify PE-reassembled SettingsWin10Recomp category rendering.
        let mut w10 = DisplayPersonalizationState::new(DisplayEdition::Win10);
        let w10_pers = render_display_personalization_rgba32(&w10, 760, 520);
        click_target(
            &mut w10,
            760,
            520,
            HitTarget::FluentSettingsCategory(ModernSettingsCategory::NetworkInternet),
        );
        assert_eq!(
            w10.settings_category,
            ModernSettingsCategory::NetworkInternet
        );
        let w10_net = render_display_personalization_rgba32(&w10, 760, 520);
        assert_ne!(w10_pers, w10_net);
    }

    #[test]
    fn procedural_wallpapers_render_distinct_edition_previews() {
        let mut xp = DisplayPersonalizationState::new(DisplayEdition::WinXp);
        xp.set_tab(DisplayTab::Desktop);
        let mut frames = Vec::new();
        for idx in [0usize, 1, 2, 3, 4, 5, 6, 8] {
            xp.select_wallpaper(idx);
            frames.push(render_display_personalization_rgba32(&xp, 420, 440));
        }
        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                assert_ne!(
                    frames[i], frames[j],
                    "wallpaper preview {i} and {j} should produce distinct pixels"
                );
            }
        }
    }

    #[test]
    fn host_truetype_renderer_and_darcy_reed_accounts_across_fluent_settings() {
        use std::cell::RefCell;

        thread_local! {
            static DRAWN: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
            static MEASURED: RefCell<usize> = const { RefCell::new(0) };
        }

        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            DRAWN.with(|d| d.borrow_mut().push(text.to_string()));
            if x >= 0 && y >= 0 && stride_px > 0 {
                let idx = (y as usize * stride_px + x as usize) * 4;
                if idx + 3 < buf.len() {
                    buf[idx..idx + 4].copy_from_slice(&rgba);
                }
            }
        }

        fn mock_measure(text: &str, style: crate::ported::text_render::TextStyle) -> i32 {
            MEASURED.with(|m| *m.borrow_mut() += 1);
            (text.chars().count() as f32 * style.size_px * 0.55).round() as i32
        }

        let _guard = crate::ported::text_render::install_host_text_renderer(
            mock_draw,
            mock_measure,
        );

        let mut w11 = DisplayPersonalizationState::new(DisplayEdition::Win11);
        DRAWN.with(|d| d.borrow_mut().clear());
        MEASURED.with(|m| *m.borrow_mut() = 0);
        let pers_px = render_display_personalization_rgba32(&w11, 760, 520);
        let pers_drawn = DRAWN.with(|d| d.borrow().clone());
        assert!(pers_drawn.iter().any(|s| s.contains("Darcy Reed")));
        assert!(pers_drawn.iter().any(|s| s.contains("C:\\Users\\user")));
        assert!(MEASURED.with(|m| *m.borrow()) > 0);

        // Select wallpaper thumbnail and verify state + pixel change.
        let alt_wp = w11.recent_wallpapers[1];
        click_target(&mut w11, 760, 520, HitTarget::FluentWallpaperThumb(alt_wp));
        let wp_px = render_display_personalization_rgba32(&w11, 760, 520);
        assert_ne!(pers_px, wp_px);

        // Navigate to Accounts and verify Darcy Reed + C:\Users\user rendered via host TrueType.
        DRAWN.with(|d| d.borrow_mut().clear());
        click_target(
            &mut w11,
            760,
            520,
            HitTarget::FluentSettingsCategory(ModernSettingsCategory::Accounts),
        );
        assert_eq!(w11.settings_category, ModernSettingsCategory::Accounts);
        let acct_px = render_display_personalization_rgba32(&w11, 760, 520);
        assert_ne!(wp_px, acct_px);
        let acct_drawn = DRAWN.with(|d| d.borrow().clone());
        assert!(acct_drawn.iter().any(|s| s.contains("Darcy Reed")));
        assert!(acct_drawn.iter().any(|s| s.contains("C:\\Users\\user")));
    }

    #[test]
    fn win10_and_win11_circular_avatar_all_11_categories_and_aero_subpages() {
        // 1. Both Win10 and Win11 emit real circular UserAvatarCircle and NEVER draw "DR" initials.
        for edition in [DisplayEdition::Win10, DisplayEdition::Win11] {
            let st = DisplayPersonalizationState::new(edition);
            let calls = emit_draw_calls(&st, 760, 520);
            let avatar_rect = calls
                .iter()
                .find_map(|c| match *c {
                    DrawCall::UserAvatarCircle { rect, .. } => Some(rect),
                    _ => None,
                })
                .expect("expected UserAvatarCircle draw call in Win10/11 sidebar");
            assert!(
                !calls.iter().any(|c| matches!(c, DrawCall::Text { text, .. } if text == "DR")),
                "sidebar user card must never fall back to DR initials"
            );

            // Rasterize and confirm non-uniform sampled avatar pixels inside the circle.
            let px = render_display_personalization_rgba32(&st, 760, 520);
            let mut distinct_colors = std::collections::HashSet::new();
            for y in (avatar_rect.y + 4)..(avatar_rect.bottom() - 4) {
                for x in (avatar_rect.x + 4)..(avatar_rect.right() - 4) {
                    let idx = ((y as usize) * 760 + (x as usize)) * 4;
                    distinct_colors.insert([px[idx], px[idx + 1], px[idx + 2]]);
                }
            }
            assert!(
                distinct_colors.len() > 8,
                "circular avatar should contain sampled photo pixels, got {} unique colors",
                distinct_colors.len()
            );
        }

        // 2. Win11: all 11 sidebar categories + all 7 Personalization sub-sections + accent/mode.
        let mut w11 = DisplayPersonalizationState::new(DisplayEdition::Win11);
        for cat in ModernSettingsCategory::ALL_WIN11 {
            w11.set_settings_category(ModernSettingsCategory::Personalization);
            click_target(
                &mut w11,
                760,
                520,
                HitTarget::FluentSettingsCategory(cat),
            );
            assert_eq!(w11.settings_category, cat);
        }
        w11.set_settings_category(ModernSettingsCategory::Personalization);
        for section in FluentNavSection::ALL {
            click_target(&mut w11, 760, 520, HitTarget::FluentNav(section));
            assert_eq!(w11.fluent_section, section);
        }
        let acc_act = click_target(&mut w11, 760, 520, HitTarget::FluentAccent(3));
        assert!(matches!(acc_act, DisplayChangeAction::Apply(_)));
        assert_eq!(w11.draft.fluent_accent_index, 3);
        let dark_act = click_target(
            &mut w11,
            760,
            520,
            HitTarget::FluentModeToggle(FluentAppMode::Dark),
        );
        assert!(matches!(dark_act, DisplayChangeAction::Apply(_)));
        assert_eq!(w11.draft.fluent_mode, FluentAppMode::Dark);

        // 3. Win7 & Win8.1 Aero Personalization subpages (Desktop Background, Screen Saver, Back).
        for edition in [DisplayEdition::Win7, DisplayEdition::Win81] {
            let mut aero = DisplayPersonalizationState::new(edition);
            click_target(
                &mut aero,
                720,
                480,
                HitTarget::AeroBottom(AeroBottomLink::DesktopBackground),
            );
            assert_eq!(aero.aero_subpage, AeroSubPage::DesktopBackground);
            click_target(&mut aero, 720, 480, HitTarget::WallpaperItem(2));
            assert_eq!(aero.draft.wallpaper_index, 2);
            click_target(&mut aero, 720, 480, HitTarget::AeroBackToGallery);
            assert_eq!(aero.aero_subpage, AeroSubPage::ThemesGallery);

            click_target(
                &mut aero,
                720,
                480,
                HitTarget::AeroBottom(AeroBottomLink::ScreenSaver),
            );
            assert_eq!(aero.aero_subpage, AeroSubPage::ScreenSaver);
            click_target(&mut aero, 720, 480, HitTarget::ScreenSaverItem(1));
            assert_eq!(aero.draft.screen_saver, ScreenSaverKind::ALL[1]);
            let prev = click_target(&mut aero, 720, 480, HitTarget::ScreenSaverPreview);
            assert_eq!(
                prev,
                DisplayChangeAction::PreviewScreenSaver(ScreenSaverKind::ALL[1])
            );
            click_target(&mut aero, 720, 480, HitTarget::AeroBackToGallery);
            assert_eq!(aero.aero_subpage, AeroSubPage::ThemesGallery);
        }
    }
}
