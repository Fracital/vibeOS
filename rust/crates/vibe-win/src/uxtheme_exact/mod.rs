//! Zero-dependency, `#![forbid(unsafe_code)]` 1:1 Rust implementation of
//! `uxtheme.dll` and the `.msstyles` visual style engine across Windows XP Luna
//! (Blue, Olive, Silver), Vista Aero, Windows 7 Aero, Windows 8.1, Windows 10
//! Fluent, and Windows 11 Mica (Light and Dark).
//!
//! Submodules:
//! - [`msstyles`]: `ThemeEra`, exact Windows visual style class/part/state
//!   catalogs (`BUTTON`, `WINDOW`, `TASKBAR`, `TASKBAND`, `STARTPANEL`,
//!   `TRAYNOTIFY`, `SCROLLBAR`, `MENU`, `TAB`, `PROGRESS`, `LISTVIEW`,
//!   `TREEVIEW`, `HEADER`, `EDIT`, `COMBOBOX`, `TRACKBAR`, `TOOLBAR`), per-era
//!   palettes/metrics, and 9-slice RGBA32 renderer.
//! - [`uxtheme_api`]: Exact `uxtheme.dll` Win32 APIs (`OpenThemeData*`,
//!   `CloseThemeData`, `DrawThemeBackground*`, `DrawThemeText*` with Aero
//!   `DTT_GLOWSIZE` white glow, `GetTheme*`, `IsTheme*`, `SetWindowTheme`,
//!   `SetPreferredAppMode` ordinal 135, and `BufferedPaint*`).

#![forbid(unsafe_code)]

pub mod msstyles;
pub mod uxtheme_api;

pub use msstyles::*;
pub use uxtheme_api::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_nine_theme_eras_render_distinct_visual_styles() {
        let mut rendered_buttons = Vec::new();
        let mut rendered_captions = Vec::new();

        for era in ThemeEra::all() {
            let mut state = UxThemeState::new(era);
            let h_btn = OpenThemeData(&mut state, 0x100, "BUTTON");
            let h_win = OpenThemeData(&mut state, 0x100, "WINDOW");
            assert_ne!(h_btn, 0);
            assert_ne!(h_win, 0);

            let mut btn_surface = Surface32::new(80, 28, Rgba32::rgb(200, 200, 200));
            assert_eq!(
                DrawThemeBackground(
                    &state,
                    h_btn,
                    &mut btn_surface,
                    BP_PUSHBUTTON,
                    PBS_NORMAL,
                    Rect::from_xywh(2, 2, 76, 24),
                    None,
                ),
                S_OK
            );

            let mut cap_surface = Surface32::new(160, 32, Rgba32::rgb(40, 40, 40));
            assert_eq!(
                DrawThemeBackground(
                    &state,
                    h_win,
                    &mut cap_surface,
                    WP_CAPTION,
                    CS_ACTIVE,
                    Rect::from_xywh(0, 0, 160, 30),
                    None,
                ),
                S_OK
            );

            // Verify Luna vs Aero filenames and corner radii.
            if matches!(
                era,
                ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver
            ) {
                assert_eq!(era.msstyles_filename(), "luna.msstyles");
            } else {
                assert_eq!(era.msstyles_filename(), "aero.msstyles");
            }

            rendered_buttons.push((era, btn_surface.pixels));
            rendered_captions.push((era, cap_surface.pixels));

            assert_eq!(CloseThemeData(&mut state, h_btn), S_OK);
            assert_eq!(CloseThemeData(&mut state, h_win), S_OK);
        }

        // Every era must produce a visually distinct active caption bar.
        for i in 0..rendered_captions.len() {
            for j in (i + 1)..rendered_captions.len() {
                assert_ne!(
                    rendered_captions[i].1, rendered_captions[j].1,
                    "eras {:?} and {:?} must have distinct caption rendering",
                    rendered_captions[i].0, rendered_captions[j].0
                );
            }
        }
        assert_eq!(rendered_buttons.len(), 9);
    }

    #[test]
    fn nine_slice_preserves_corners_stretches_center_and_enforces_clip_rect() {
        let mut sprite_surf = Surface32::new(12, 12, Rgba32::rgb(20, 140, 220));
        // Paint unique colors in each 3x3 corner and on the border edges.
        let tl = Rgba32::rgb(255, 0, 0);
        let tr = Rgba32::rgb(0, 255, 0);
        let bl = Rgba32::rgb(0, 0, 255);
        let br = Rgba32::rgb(255, 255, 0);
        sprite_surf.set_pixel(0, 0, tl);
        sprite_surf.set_pixel(11, 0, tr);
        sprite_surf.set_pixel(0, 11, bl);
        sprite_surf.set_pixel(11, 11, br);

        let sprite = NineSliceSprite {
            surface: sprite_surf,
            margins: SizingMargins::uniform(3),
            content_margins: SizingMargins::uniform(2),
            partially_transparent: false,
            overlay: OverlayGlyph::None,
        };

        let bg = Rgba32::rgb(10, 10, 10);
        let mut dst = Surface32::new(64, 48, bg);
        let dest_rect = Rect::from_xywh(4, 4, 50, 34);
        let clip_rect = Rect::from_xywh(4, 4, 40, 34);
        render_nine_slice(&mut dst, &sprite, dest_rect, Some(clip_rect));

        // Unclipped corners match exactly.
        assert_eq!(dst.get_pixel(4, 4), Some(tl));
        assert_eq!(dst.get_pixel(4, 37), Some(bl));
        // Center is filled with stretched center color.
        assert_eq!(dst.get_pixel(25, 20), Some(Rgba32::rgb(20, 140, 220)));
        // Right edge outside clip_rect remains untouched background.
        assert_eq!(dst.get_pixel(53, 4), Some(bg));
        assert_eq!(dst.get_pixel(53, 37), Some(bg));

        // Full unclipped draw preserves all 4 corners.
        let mut full = Surface32::new(64, 48, bg);
        render_nine_slice(&mut full, &sprite, dest_rect, None);
        assert_eq!(full.get_pixel(4, 4), Some(tl));
        assert_eq!(full.get_pixel(53, 4), Some(tr));
        assert_eq!(full.get_pixel(4, 37), Some(bl));
        assert_eq!(full.get_pixel(53, 37), Some(br));

        // Tiny destination rect smaller than margins must not panic.
        render_nine_slice(&mut full, &sprite, Rect::from_xywh(0, 0, 2, 2), None);
    }

    #[test]
    fn buffered_paint_lifecycle_clear_set_alpha_and_commit_vs_discard() {
        let mut state = UxThemeState::new(ThemeEra::Win10Fluent);
        assert_eq!(BufferedPaintInit(&mut state), S_OK);
        assert_eq!(state.buffered_paint_init_count, 1);

        let bg = Rgba32::rgb(20, 30, 40);
        let mut target = Surface32::new(100, 60, bg);
        let target_rect = Rect::from_xywh(10, 10, 60, 30);

        let params = BP_PAINTPARAMS {
            dw_flags: BPPF_ERASE,
            source_constant_alpha: 255,
            ..Default::default()
        };
        let hpb = BeginBufferedPaint(
            &mut state,
            &target,
            target_rect,
            BP_BUFFERFORMAT::BPBF_TOPDOWNDIB,
            Some(&params),
        )
        .expect("BeginBufferedPaint should return a valid handle");

        let h_btn = OpenThemeData(&mut state, 0x200, "BUTTON");
        assert_ne!(h_btn, 0);

        // Draw a themed button into the offscreen buffer.
        {
            let mut offscreen = state.buffered_paint_surface(hpb).unwrap().clone();
            assert_eq!(
                DrawThemeBackground(
                    &state,
                    h_btn,
                    &mut offscreen,
                    BP_PUSHBUTTON,
                    PBS_HOT,
                    Rect::from_xywh(0, 0, 60, 30),
                    None,
                ),
                S_OK
            );
            *state.buffered_paint_surface_mut(hpb).unwrap() = offscreen;
        }

        // Clear a sub-rect and adjust alpha on another sub-rect.
        assert_eq!(
            BufferedPaintClear(&mut state, hpb, Some(Rect::from_xywh(10, 10, 5, 5))),
            S_OK
        );
        assert_eq!(
            BufferedPaintSetAlpha(&mut state, hpb, Some(Rect::from_xywh(20, 15, 20, 10)), 128),
            S_OK
        );

        // Commit to target surface.
        assert_eq!(EndBufferedPaint(&mut state, hpb, &mut target, true), S_OK);

        // Cleared pixel preserves underlying target background.
        assert_eq!(target.get_pixel(11, 11), Some(bg));
        // Painted region was composited onto target.
        assert_ne!(target.get_pixel(30, 20), Some(bg));
        // Region outside target_rect was untouched.
        assert_eq!(target.get_pixel(0, 0), Some(bg));

        // Discard path (f_update_target = false) must leave target unchanged.
        let snapshot = target.clone();
        let hpb2 = BeginBufferedPaint(
            &mut state,
            &target,
            target_rect,
            BP_BUFFERFORMAT::BPBF_TOPDOWNDIB,
            None,
        )
        .unwrap();
        state
            .buffered_paint_surface_mut(hpb2)
            .unwrap()
            .clear(Rgba32::rgb(255, 0, 255));
        assert_eq!(EndBufferedPaint(&mut state, hpb2, &mut target, false), S_OK);
        assert_eq!(target, snapshot);

        assert_eq!(BufferedPaintUnInit(&mut state), S_OK);
        assert_eq!(state.buffered_paint_init_count, 0);
        assert_eq!(BufferedPaintUnInit(&mut state), E_FAIL);
    }

    #[test]
    fn draw_theme_text_ex_renders_aero_white_glow_custom_color_and_calcrect() {
        let mut state = UxThemeState::new(ThemeEra::Win7Aero);
        let h_win = OpenThemeData(&mut state, 0x300, "WINDOW");
        assert_ne!(h_win, 0);

        // Measure text with DT_CALCRECT first.
        let mut measure_rect = Rect::from_xywh(16, 12, 0, 0);
        assert_eq!(
            DrawThemeTextEx(
                &state,
                h_win,
                &mut Surface32::new(160, 40, Rgba32::BLACK),
                WP_CAPTION,
                CS_ACTIVE,
                "AERO",
                DT_SINGLELINE | DT_CALCRECT,
                &mut measure_rect,
                None,
            ),
            S_OK
        );
        assert_eq!(measure_rect.width(), 4 * 6 - 1);
        assert_eq!(measure_rect.height(), 7);

        // Render onto dark glass background with DTT_GLOWSIZE + DTT_TEXTCOLOR.
        let dark_glass = Rgba32::rgb(20, 40, 70);
        let mut surface = Surface32::new(160, 40, dark_glass);
        let mut draw_rect = Rect::from_xywh(16, 12, 120, 16);
        let opts = DTTOPTS {
            dw_flags: DTT_TEXTCOLOR | DTT_GLOWSIZE | DTT_COMPOSITED,
            cr_text: Rgba32::rgb(10, 10, 10).to_colorref(),
            i_glow_size: 8,
            f_composited: true,
            ..Default::default()
        };
        assert_eq!(
            DrawThemeTextEx(
                &state,
                h_win,
                &mut surface,
                WP_CAPTION,
                CS_ACTIVE,
                "AERO",
                DT_SINGLELINE | DT_VCENTER,
                &mut draw_rect,
                Some(&opts),
            ),
            S_OK
        );

        // Halo pixels just above the text must be brightened toward white by the Aero glow.
        let halo_px = surface.get_pixel(18, 12).unwrap();
        assert!(
            halo_px.r > dark_glass.r && halo_px.g > dark_glass.g && halo_px.b > dark_glass.b,
            "expected Aero white glow halo brighter than dark glass, got {:?}",
            halo_px
        );

        // Foreground glyph pixels must reflect DTT_TEXTCOLOR (darker than glow).
        let mut saw_dark_glyph = false;
        for y in 16..24 {
            for x in 16..42 {
                let px = surface.get_pixel(x, y).unwrap();
                if px.r <= 20 && px.g <= 20 && px.b <= 20 {
                    saw_dark_glyph = true;
                }
            }
        }
        assert!(saw_dark_glyph, "expected DTT_TEXTCOLOR dark glyph pixels");
    }

    #[test]
    fn set_preferred_app_mode_and_set_window_theme_control_dark_mode() {
        let mut state = UxThemeState::new(ThemeEra::Win11MicaLight);
        let hwnd_main: HWND = 0x401;
        let hwnd_unthemed: HWND = 0x402;
        let hwnd_dark_explorer: HWND = 0x403;

        // Default light mode -> light fill color.
        let h_light = OpenThemeData(&mut state, hwnd_main, "BUTTON");
        let mut light_fill: COLORREF = 0;
        assert_eq!(
            GetThemeColor(
                &state,
                h_light,
                BP_PUSHBUTTON,
                PBS_NORMAL,
                TMT_FILLCOLOR,
                &mut light_fill
            ),
            S_OK
        );
        assert!(Rgba32::from_colorref(light_fill).r > 200);

        // Ordinal 135 SetPreferredAppMode(ForceDark) switches handles to Win11MicaDark.
        let prev = SetPreferredAppMode(&mut state, PreferredAppMode::ForceDark);
        assert_eq!(prev, PreferredAppMode::Default);
        let h_dark = OpenThemeData(&mut state, hwnd_main, "BUTTON");
        let mut dark_fill: COLORREF = 0;
        assert_eq!(
            GetThemeColor(
                &state,
                h_dark,
                BP_PUSHBUTTON,
                PBS_NORMAL,
                TMT_FILLCOLOR,
                &mut dark_fill
            ),
            S_OK
        );
        assert!(Rgba32::from_colorref(dark_fill).r < 80);

        // SetPreferredAppMode(ForceLight) forces light mode back, unless overridden.
        assert_eq!(
            SetPreferredAppMode(&mut state, PreferredAppMode::ForceLight),
            PreferredAppMode::ForceDark
        );
        assert_eq!(state.effective_era(false), ThemeEra::Win11MicaLight);

        // AllowDark + system_dark_mode OR DarkMode_Explorer subclass enables dark mode.
        SetPreferredAppMode(&mut state, PreferredAppMode::AllowDark);
        assert_eq!(
            SetWindowTheme(&mut state, hwnd_dark_explorer, Some("DarkMode_Explorer"), None),
            S_OK
        );
        let h_exp = OpenThemeData(&mut state, hwnd_dark_explorer, "SCROLLBAR");
        assert_ne!(h_exp, 0);
        assert_eq!(state.handles[&h_exp].era, ThemeEra::Win11MicaDark);

        // SetWindowTheme(hwnd, "", "") disables visual styles for that HWND.
        assert_eq!(
            SetWindowTheme(&mut state, hwnd_unthemed, Some(""), Some("")),
            S_OK
        );
        assert_eq!(OpenThemeData(&mut state, hwnd_unthemed, "BUTTON"), 0);
    }

    #[test]
    fn theme_query_apis_dpi_scaling_and_content_extent_roundtrip() {
        let mut state = UxThemeState::new(ThemeEra::VistaAero);
        let h_96 = OpenThemeDataForDpi(&mut state, 0x500, "BUTTON", 96);
        let h_192 = OpenThemeDataForDpi(&mut state, 0x500, "BUTTON", 192);
        assert_ne!(h_96, 0);
        assert_ne!(h_192, 0);

        // GetThemePartSize scales linearly with DPI.
        let mut sz96 = SIZE::default();
        let mut sz192 = SIZE::default();
        assert_eq!(
            GetThemePartSize(&state, h_96, BP_CHECKBOX, CBS_CHECKEDNORMAL, None, THEMESIZE::TS_TRUE, &mut sz96),
            S_OK
        );
        assert_eq!(
            GetThemePartSize(&state, h_192, BP_CHECKBOX, CBS_CHECKEDNORMAL, None, THEMESIZE::TS_TRUE, &mut sz192),
            S_OK
        );
        assert_eq!(sz96, SIZE { cx: 13, cy: 13 });
        assert_eq!(sz192, SIZE { cx: 26, cy: 26 });

        // ContentRect / Extent round-trip.
        let outer = Rect::from_xywh(10, 20, 100, 30);
        let mut content = Rect::default();
        let mut extent = Rect::default();
        assert_eq!(
            GetThemeBackgroundContentRect(&state, h_96, BP_PUSHBUTTON, PBS_NORMAL, outer, &mut content),
            S_OK
        );
        assert_eq!(
            GetThemeBackgroundExtent(&state, h_96, BP_PUSHBUTTON, PBS_NORMAL, content, &mut extent),
            S_OK
        );
        assert_eq!(extent, outer);

        // Margins, metrics, ints, bools, sys colors, sys sizes, part defined, transparency.
        let mut margins = MARGINS::default();
        assert_eq!(
            GetThemeMargins(&state, h_96, BP_PUSHBUTTON, PBS_NORMAL, TMT_SIZINGMARGINS, None, &mut margins),
            S_OK
        );
        assert!(margins.cx_left_width >= 3);

        let mut cap_h = 0;
        assert_eq!(GetThemeMetric(&state, h_192, 0, 0, TMT_CAPTIONBARHEIGHT, &mut cap_h), S_OK);
        assert_eq!(cap_h, 29 * 2);

        let mut corner_r = 0;
        assert_eq!(GetThemeInt(&state, h_96, BP_PUSHBUTTON, PBS_NORMAL, TMT_ROUNDCORNERWIDTH, &mut corner_r), S_OK);
        assert_eq!(corner_r, 3);

        let mut transparent = false;
        assert_eq!(GetThemeBool(&state, h_96, BP_RADIOBUTTON, RBS_CHECKEDNORMAL, TMT_TRANSPARENT, &mut transparent), S_OK);
        assert!(transparent);
        assert!(IsThemeBackgroundPartiallyTransparent(&state, h_96, BP_RADIOBUTTON, RBS_CHECKEDNORMAL));
        assert!(IsThemePartDefined(&state, h_96, BP_PUSHBUTTON, PBS_NORMAL));
        assert!(!IsThemePartDefined(&state, h_96, 999, 1));

        assert_ne!(GetThemeSysColor(&state, h_96, COLOR_HIGHLIGHT), 0);
        assert_eq!(GetThemeSysSize(&state, h_96, SM_CXVSCROLL), 17);

        // App properties, dialog texture, and EnableTheming toggle.
        assert!(IsAppThemed(&state));
        assert!(IsThemeActive(&state));
        assert_eq!(EnableThemeDialogTexture(&mut state, 0x500, ETDT_ENABLETAB), S_OK);
        assert_eq!(state.dialog_textures[&0x500], ETDT_ENABLETAB);
        SetThemeAppProperties(&mut state, STAP_ALLOW_NONCLIENT);
        assert_eq!(GetThemeAppProperties(&state), STAP_ALLOW_NONCLIENT);
        assert_eq!(EnableTheming(&mut state, false), S_OK);
        assert!(!IsAppThemed(&state));
        assert!(!IsThemeActive(&state));
        assert_eq!(OpenThemeData(&mut state, 0x500, "BUTTON"), 0);
    }

    #[test]
    fn full_msstyles_class_catalog_renders_cleanly_via_draw_theme_background_ex() {
        let mut state = UxThemeState::new(ThemeEra::XpLunaBlue);
        let classes_and_parts = [
            ("BUTTON", BP_PUSHBUTTON, PBS_DEFAULTED),
            ("BUTTON", BP_CHECKBOX, CBS_CHECKEDNORMAL),
            ("BUTTON", BP_RADIOBUTTON, RBS_CHECKEDNORMAL),
            ("BUTTON", BP_GROUPBOX, GBS_NORMAL),
            ("WINDOW", WP_CAPTION, CS_ACTIVE),
            ("WINDOW", WP_MINBUTTON, MINBS_HOT),
            ("WINDOW", WP_MAXBUTTON, MAXBS_NORMAL),
            ("WINDOW", WP_CLOSEBUTTON, CLS_HOT),
            ("TASKBAR", TBP_BACKGROUNDBOTTOM, 1),
            ("TASKBAND", TDP_FLASHBUTTON, 2),
            ("STARTPANEL", SPP_USERPANE, 1),
            ("TRAYNOTIFY", TNP_BACKGROUND, 1),
            ("SCROLLBAR", SBP_ARROWBTN, ABS_UPNORMAL),
            ("SCROLLBAR", SBP_THUMBBTNVERT, SCRBS_HOT),
            ("SCROLLBAR", SBP_LOWERTRACKVERT, SCRBS_NORMAL),
            ("MENU", MENU_POPUPITEM, MPI_HOT),
            ("TAB", TABP_TABITEM, TIS_SELECTED),
            ("PROGRESS", PP_CHUNK, PBFS_NORMAL),
            ("LISTVIEW", LVP_LISTITEM, LISS_SELECTED),
            ("TREEVIEW", TVP_GLYPH, GLPS_OPENED),
            ("HEADER", HP_HEADERITEM, HIS_HOT),
            ("EDIT", EP_EDITTEXT, ETS_FOCUSED),
            ("COMBOBOX", CP_DROPDOWNBUTTON, CBXS_HOT),
            ("TRACKBAR", TKP_THUMB, TUS_HOT),
            ("TOOLBAR", TP_BUTTON, TS_CHECKED),
        ];

        for (class_name, part, st) in classes_and_parts {
            let h = OpenThemeData(&mut state, 0x600, class_name);
            assert_ne!(h, 0, "failed to open class {class_name}");
            assert!(IsThemePartDefined(&state, h, part, st));

            let bg = Rgba32::rgb(123, 45, 67);
            let mut surf = Surface32::new(48, 32, bg);
            let opts = DTBGOPTS {
                dw_flags: DTBG_CLIPRECT,
                rc_clip: Rect::from_xywh(0, 0, 48, 32),
                ..Default::default()
            };
            assert_eq!(
                DrawThemeBackgroundEx(
                    &state,
                    h,
                    &mut surf,
                    part,
                    st,
                    Rect::from_xywh(4, 4, 40, 24),
                    Some(&opts),
                ),
                S_OK
            );
            assert!(
                surf.pixels.iter().any(|&p| p != bg),
                "class {class_name} part {part} state {st} produced no visible pixels"
            );
            assert_eq!(CloseThemeData(&mut state, h), S_OK);
        }
    }
}
