//! 1:1 Clean-Room Rust `dwmapi.dll` + `uDWM.dll` + `dwmcore.dll` Windows API
//! surface across Windows Vista, Windows 7, Windows 8.1, Windows 10, and
//! Windows 11.
//!
//! Submodules:
//! - [`dwmapi`]: Exported `dwmapi.dll` Win32 API surface (`DwmIsCompositionEnabled`,
//!   `DwmEnableComposition`, `DwmEnableBlurBehindWindow`,
//!   `DwmExtendFrameIntoClientArea`, `DwmGetWindowAttribute`,
//!   `DwmSetWindowAttribute`, `DwmGetColorizationColor`,
//!   `DwmGetColorizationParameters`, `DwmRegisterThumbnail`,
//!   `DwmUnregisterThumbnail`, `DwmUpdateThumbnailProperties`,
//!   `DwmQueryThumbnailSourceSize`, `DwmGetCompositionTimingInfo`, `DwmFlush`,
//!   `DwmDefWindowProc`, `DwmInvalidateIconicBitmaps`, `DwmSetIconicThumbnail`,
//!   `DwmSetIconicLivePreviewBitmap`, `DwmEnableMMCSS`, `DwmAttachMilContent`,
//!   `DwmDetachMilContent`).
//! - [`udwm_dwmcore`]: `uDWM.dll` + `dwmcore.dll` internal compositor state
//!   (`SetWindowCompositionAttribute`, `CDesktopManager`, `CTopLevelWindow`,
//!   `CComposition`, `CVisual`, `CDirtyRegion`).
//!
//! Zero external crate dependencies; `#![forbid(unsafe_code)]`; compiles cleanly
//! on both native targets and `wasm32-unknown-unknown`.

#![forbid(unsafe_code)]

pub mod dwmapi;
pub mod udwm_dwmcore;

pub use dwmapi::*;
pub use udwm_dwmcore::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vista_win7_aero_glass_blur_sheet_of_glass_thumbnails_and_hittest() {
        let mut dm = CDesktopManager::new(WindowsEdition::Windows7, DwmRect::new(0, 0, 1920, 1080));

        // Composition starts enabled on Windows 7.
        let mut enabled = false;
        assert_eq!(DwmIsCompositionEnabled(&dm, &mut enabled), S_OK);
        assert!(enabled);

        let hwnd_main: HWND = 0x1001;
        let hwnd_host: HWND = 0x1002;
        dm.register_window(hwnd_main, DwmRect::new(100, 80, 640, 480), 10);
        dm.register_window(hwnd_host, DwmRect::new(800, 80, 320, 240), 20);

        // Sheet-of-glass (-1, -1, -1, -1) extends glass across entire client area.
        let sog = MARGINS::sheet_of_glass();
        assert!(sog.is_sheet_of_glass());
        assert_eq!(DwmExtendFrameIntoClientArea(&mut dm, hwnd_main, &sog), S_OK);
        assert!(dm.windows[&hwnd_main].glass_margins.is_sheet_of_glass());
        // Translucent glass window must not be marked opaque in dwmcore.
        let vid = dm.windows[&hwnd_main].visual_id.unwrap();
        assert!(!dm.composition.visual(vid).unwrap().opaque);

        // DwmEnableBlurBehindWindow with all flags.
        let bb = DWM_BLURBEHIND {
            dw_flags: DWM_BB_ENABLE | DWM_BB_BLURREGION | DWM_BB_TRANSITIONONMAXIMIZED,
            f_enable: true,
            h_rgn_blur: 0xDEAD_BEEF,
            f_transition_on_maximized: true,
        };
        assert_eq!(DwmEnableBlurBehindWindow(&mut dm, hwnd_host, &bb), S_OK);
        assert!(dm.windows[&hwnd_host].blur_behind.enabled);
        assert_eq!(dm.windows[&hwnd_host].blur_behind.blur_region, 0xDEAD_BEEF);
        assert!(dm.windows[&hwnd_host].blur_behind.transition_on_maximized);

        // Colorization color & undocumented DWMCOLORIZATIONPARAMS.
        let mut color = 0u32;
        let mut opaque = true;
        assert_eq!(DwmGetColorizationColor(&dm, &mut color, &mut opaque), S_OK);
        assert_eq!(color, 0xC474_B8FC);
        assert!(!opaque);

        let mut cparams = DWMCOLORIZATIONPARAMS::default();
        assert_eq!(DwmGetColorizationParameters(&dm, &mut cparams), S_OK);
        assert_eq!(cparams.clr_color, 0xC474_B8FC);
        assert_eq!(cparams.clr_after_glow_balance, 43);
        assert_eq!(cparams.clr_blur_balance, 49);

        // Live DWM thumbnail registration, update, size query, and unregistration.
        let mut thumb: HTHUMBNAIL = 0;
        assert_eq!(
            DwmRegisterThumbnail(&mut dm, hwnd_host, hwnd_main, &mut thumb),
            S_OK
        );
        assert_ne!(thumb, 0);

        let mut src_size = SIZE::default();
        assert_eq!(DwmQueryThumbnailSourceSize(&dm, thumb, &mut src_size), S_OK);
        assert_eq!(src_size, SIZE::new(640, 480));

        let props = DWM_THUMBNAIL_PROPERTIES {
            dw_flags: DWM_TNP_RECTDESTINATION
                | DWM_TNP_OPACITY
                | DWM_TNP_VISIBLE
                | DWM_TNP_SOURCECLIENTAREAONLY,
            rc_destination: RECT::new(10, 10, 210, 160),
            rc_source: RECT::default(),
            opacity: 220,
            f_visible: true,
            f_source_client_area_only: true,
        };
        assert_eq!(DwmUpdateThumbnailProperties(&mut dm, thumb, &props), S_OK);
        assert_eq!(DwmQueryThumbnailSourceSize(&dm, thumb, &mut src_size), S_OK);
        // Win7 borders: 8px left/right/bottom, 30px titlebar -> 624 x 442 client area.
        assert_eq!(src_size, SIZE::new(640 - 16, 480 - 30 - 8));
        assert_eq!(DwmUnregisterThumbnail(&mut dm, thumb), S_OK);
        assert_eq!(DwmQueryThumbnailSourceSize(&dm, thumb, &mut src_size), E_HANDLE);

        // DwmDefWindowProc exact WM_NCHITTEST on Win7 29/27/49 x 20 glass pill.
        let m = dm.windows[&hwnd_main].compute_metrics(WindowsEdition::Windows7, 1.0);
        assert_eq!(m.min_btn.w, 29);
        assert_eq!(m.max_btn.w, 27);
        assert_eq!(m.close_btn.w, 49);
        assert_eq!(m.close_btn.h, 20);

        let mut lres: LRESULT = 0;
        let close_lp = make_lparam((m.close_btn.x + 10) as i16, (m.close_btn.y + 10) as i16);
        assert!(DwmDefWindowProc(&mut dm, hwnd_main, WM_NCHITTEST, 0, close_lp, &mut lres));
        assert_eq!(lres, HTCLOSE);

        let max_lp = make_lparam((m.max_btn.x + 10) as i16, (m.max_btn.y + 10) as i16);
        assert!(DwmDefWindowProc(&mut dm, hwnd_main, WM_NCHITTEST, 0, max_lp, &mut lres));
        assert_eq!(lres, HTMAXBUTTON);

        let min_lp = make_lparam((m.min_btn.x + 10) as i16, (m.min_btn.y + 10) as i16);
        assert!(DwmDefWindowProc(&mut dm, hwnd_main, WM_NCHITTEST, 0, min_lp, &mut lres));
        assert_eq!(lres, HTMINBUTTON);

        // Hovering and pressing Close button updates button state.
        assert!(DwmDefWindowProc(
            &mut dm,
            hwnd_main,
            WM_NCMOUSEMOVE,
            HTCLOSE as WPARAM,
            close_lp,
            &mut lres
        ));
        assert_eq!(dm.windows[&hwnd_main].buttons.close, CaptionButtonState::Hover);
        assert!(DwmDefWindowProc(
            &mut dm,
            hwnd_main,
            WM_NCLBUTTONDOWN,
            HTCLOSE as WPARAM,
            close_lp,
            &mut lres
        ));
        assert_eq!(dm.windows[&hwnd_main].buttons.close, CaptionButtonState::Pressed);

        // Outside caption buttons returns false so DefWindowProc handles caption/client.
        let client_lp = make_lparam(200, 200);
        assert!(!DwmDefWindowProc(&mut dm, hwnd_main, WM_NCHITTEST, 0, client_lp, &mut lres));

        // Disabling composition on Windows 7 succeeds and causes DWM calls to return DWM_E_COMPOSITIONDISABLED.
        assert_eq!(DwmEnableComposition(&mut dm, DWM_EC_DISABLECOMPOSITION), S_OK);
        assert_eq!(DwmIsCompositionEnabled(&dm, &mut enabled), S_OK);
        assert!(!enabled);
        assert_eq!(
            DwmExtendFrameIntoClientArea(&mut dm, hwnd_main, &sog),
            DWM_E_COMPOSITIONDISABLED
        );
        assert_eq!(DwmFlush(&mut dm), DWM_E_COMPOSITIONDISABLED);
        assert_eq!(DwmEnableComposition(&mut dm, DWM_EC_ENABLECOMPOSITION), S_OK);
        assert_eq!(DwmIsCompositionEnabled(&dm, &mut enabled), S_OK);
        assert!(enabled);
    }

    #[test]
    fn win10_acrylic_set_window_composition_attribute_and_extended_frame_bounds() {
        let mut dm = CDesktopManager::new(WindowsEdition::Windows10, DwmRect::new(0, 0, 1920, 1080));

        // On Windows 10, DwmEnableComposition(DISABLE) returns S_OK without disabling composition.
        assert_eq!(DwmEnableComposition(&mut dm, DWM_EC_DISABLECOMPOSITION), S_OK);
        let mut enabled = false;
        assert_eq!(DwmIsCompositionEnabled(&dm, &mut enabled), S_OK);
        assert!(enabled);

        let hwnd: HWND = 0x2001;
        dm.register_window(hwnd, DwmRect::new(100, 100, 500, 400), 1);

        // Apply Acrylic blur behind via SetWindowCompositionAttribute(WCA_ACCENT_POLICY = 19).
        let policy = ACCENT_POLICY {
            accent_state: ACCENT_STATE::ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: 2,
            gradient_color: 0xCC20_2020,
            animation_id: 0,
        };
        let data = WINDOWCOMPOSITIONATTRIBDATA {
            attrib: WINDOWCOMPOSITIONATTRIB::WCA_ACCENT_POLICY,
            data: WcaData::AccentPolicy(policy),
        };
        assert!(SetWindowCompositionAttribute(&mut dm, hwnd, &data));
        assert_eq!(
            GetWindowCompositionAttribute(&dm, hwnd, WINDOWCOMPOSITIONATTRIB::WCA_ACCENT_POLICY),
            Some(WcaData::AccentPolicy(policy))
        );

        // ACCENT_INVALID_STATE is rejected.
        let invalid = WINDOWCOMPOSITIONATTRIBDATA {
            attrib: WINDOWCOMPOSITIONATTRIB::WCA_ACCENT_POLICY,
            data: WcaData::AccentPolicy(ACCENT_POLICY {
                accent_state: ACCENT_STATE::ACCENT_INVALID_STATE,
                ..ACCENT_POLICY::default()
            }),
        };
        assert!(!SetWindowCompositionAttribute(&mut dm, hwnd, &invalid));

        // DWMWA_EXTENDED_FRAME_BOUNDS on Win10 excludes the 7px invisible resize border on left/right/bottom.
        let ext = DwmGetWindowAttribute(&dm, hwnd, DWMWA_EXTENDED_FRAME_BOUNDS).unwrap();
        assert_eq!(ext, DwmAttrValue::Rect(RECT::new(107, 100, 593, 493)));

        // DwmGetCompositionTimingInfo on Win10 requires hwnd == 0.
        let mut info = DWM_TIMING_INFO::new_initialized();
        assert_eq!(DwmGetCompositionTimingInfo(&dm, hwnd, &mut info), E_INVALIDARG);
        assert_eq!(DwmFlush(&mut dm), S_OK);
        assert_eq!(DwmGetCompositionTimingInfo(&dm, 0, &mut info), S_OK);
        assert_eq!(info.rate_refresh.ui_numerator, 60);
        assert_eq!(info.rate_refresh.ui_denominator, 1);
        assert_eq!(info.qpc_refresh_period, 166_667);
        assert_eq!(info.c_frame, 1);
        assert_eq!(info.qpc_vblank, 166_667);
    }

    #[test]
    fn win11_mica_corners_dark_mode_colors_and_iconic_bitmaps() {
        let mut dm = CDesktopManager::new(WindowsEdition::Windows11, DwmRect::new(0, 0, 2560, 1440));
        let hwnd: HWND = 0x3001;
        dm.register_window(hwnd, DwmRect::new(200, 120, 800, 600), 5);

        // Win11 Mica backdrop (DWMSBT_MAINWINDOW = 2).
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttrValue::U32(DWM_SYSTEMBACKDROP_TYPE::DWMSBT_MAINWINDOW as u32),
            ),
            S_OK
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, hwnd, DWMWA_SYSTEMBACKDROP_TYPE),
            Ok(DwmAttrValue::U32(2))
        );

        // Win11 rounded corners & dark mode.
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DwmAttrValue::U32(DWM_WINDOW_CORNER_PREFERENCE::DWMWCP_ROUND as u32),
            ),
            S_OK
        );
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmAttrValue::Bool(true),
            ),
            S_OK
        );
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_BORDER_COLOR,
                DwmAttrValue::Color(0x00C0_6700),
            ),
            S_OK
        );
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_CAPTION_COLOR,
                DwmAttrValue::Color(0x0020_2020),
            ),
            S_OK
        );
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_TEXT_COLOR,
                DwmAttrValue::Color(0x00FF_FFFF),
            ),
            S_OK
        );

        assert_eq!(
            DwmGetWindowAttribute(&dm, hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE),
            Ok(DwmAttrValue::Bool(true))
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, hwnd, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS),
            Ok(DwmAttrValue::U32(1))
        );
        // Read-only attribute cannot be set.
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                hwnd,
                DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
                DwmAttrValue::U32(4),
            ),
            E_INVALIDARG
        );

        // Win11 46x32 caption button hit-test.
        let m = dm.windows[&hwnd].compute_metrics(WindowsEdition::Windows11, 1.0);
        assert_eq!(m.corner_radius_top, 8);
        assert_eq!(m.corner_radius_bottom, 8);
        assert_eq!(m.close_btn.w, 46);
        assert_eq!(m.close_btn.h, 32);

        // Iconic thumbnail + live preview + MMCSS + MIL content.
        assert_eq!(
            DwmSetWindowAttribute(&mut dm, hwnd, DWMWA_HAS_ICONIC_BITMAP, DwmAttrValue::Bool(true)),
            S_OK
        );
        assert_eq!(
            DwmSetIconicThumbnail(&mut dm, hwnd, 0xB001, DWM_SIT_DISPLAYFRAME),
            S_OK
        );
        assert_eq!(
            DwmSetIconicLivePreviewBitmap(
                &mut dm,
                hwnd,
                0xB002,
                Some(POINT::new(8, 32)),
                DWM_SIT_DISPLAYFRAME,
            ),
            S_OK
        );
        assert!(dm.windows[&hwnd].iconic_thumbnail.is_some());
        assert!(dm.windows[&hwnd].iconic_live_preview.is_some());
        assert_eq!(DwmInvalidateIconicBitmaps(&mut dm, hwnd), S_OK);
        assert!(dm.windows[&hwnd].iconic_thumbnail.is_none());
        assert!(dm.windows[&hwnd].iconic_bitmaps_invalidated);

        assert_eq!(DwmEnableMMCSS(&mut dm, true), S_OK);
        assert!(dm.mmcss_enabled);
        assert_eq!(DwmAttachMilContent(&mut dm, hwnd), S_OK);
        assert!(dm.windows[&hwnd].mil_content_attached);
        assert_eq!(DwmDetachMilContent(&mut dm, hwnd), S_OK);
        assert!(!dm.windows[&hwnd].mil_content_attached);
    }

    #[test]
    fn aero_peek_and_inherited_cloaking_flags() {
        let mut dm = CDesktopManager::new(WindowsEdition::Windows7, DwmRect::new(0, 0, 1920, 1080));
        let h_target: HWND = 0x4001;
        let h_other: HWND = 0x4002;
        let h_child: HWND = 0x4003;
        let h_gadget: HWND = 0x4004;

        dm.register_window(h_target, DwmRect::new(0, 0, 400, 300), 1);
        dm.register_window(h_other, DwmRect::new(100, 100, 400, 300), 2);
        dm.register_window(h_child, DwmRect::new(120, 120, 200, 150), 3);
        dm.register_window(h_gadget, DwmRect::new(1600, 40, 200, 200), 4);

        dm.windows.get_mut(&h_child).unwrap().owner = Some(h_other);
        assert_eq!(
            DwmSetWindowAttribute(
                &mut dm,
                h_gadget,
                DWMWA_EXCLUDED_FROM_PEEK,
                DwmAttrValue::Bool(true),
            ),
            S_OK
        );

        // App-cloaking h_other causes h_child to report DWM_CLOAKED_INHERITED.
        assert_eq!(
            DwmSetWindowAttribute(&mut dm, h_other, DWMWA_CLOAK, DwmAttrValue::Bool(true)),
            S_OK
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_other, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(DWM_CLOAKED_APP))
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_child, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(DWM_CLOAKED_INHERITED))
        );
        assert_eq!(
            DwmSetWindowAttribute(&mut dm, h_other, DWMWA_CLOAK, DwmAttrValue::Bool(false)),
            S_OK
        );

        // Aero Peek targeting h_target cloaks h_other and h_child with DWM_CLOAKED_SHELL,
        // leaves h_target and h_gadget (excluded_from_peek) uncloaked.
        assert!(dm.enter_aero_peek(Some(h_target)));
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_target, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(0))
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_gadget, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(0))
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_other, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(DWM_CLOAKED_SHELL))
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_child, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(DWM_CLOAKED_SHELL | DWM_CLOAKED_INHERITED))
        );

        dm.exit_aero_peek();
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_other, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(0))
        );
        assert_eq!(
            DwmGetWindowAttribute(&dm, h_child, DWMWA_CLOAKED),
            Ok(DwmAttrValue::U32(0))
        );
    }

    #[test]
    fn dwmcore_visual_tree_zorder_inheritance_occlusion_and_minimal_dirty_rects() {
        let mut comp = CComposition::new(DwmRect::new(0, 0, 1920, 1080));

        // Back opaque visual completely covered by front opaque visual.
        let v_back = comp.create_visual(None, DwmRect::new(100, 100, 200, 200));
        comp.visual_mut(v_back).unwrap().z_order = 1;
        comp.visual_mut(v_back).unwrap().opaque = true;

        // Front opaque visual covering v_back completely.
        let v_front = comp.create_visual(None, DwmRect::new(50, 50, 300, 300));
        comp.visual_mut(v_front).unwrap().z_order = 10;
        comp.visual_mut(v_front).unwrap().opaque = true;

        // Parent group with transform + clip + 0.5 opacity, and a child visual.
        let v_group = comp.create_visual(None, DwmRect::new(0, 0, 400, 400));
        {
            let g = comp.visual_mut(v_group).unwrap();
            g.z_order = 20;
            g.opaque = false;
            g.opacity = 0.5;
            g.transform = Transform2D::translation(500.0, 200.0);
            g.clip = Some(DwmRect::new(0, 0, 150, 150));
        }
        let v_child = comp.create_visual(Some(v_group), DwmRect::new(20, 20, 200, 200));
        {
            let c = comp.visual_mut(v_child).unwrap();
            c.opacity = 0.5;
            c.opaque = false;
        }

        // Frame 1: v_back is occlusion-culled by v_front; v_child inherits transform, clip, and opacity.
        let r1 = comp.commit_frame();
        assert_eq!(r1.frame_index, 1);
        assert_eq!(r1.qpc_vblank, 166_667);
        assert_eq!(r1.culled_count, 1);
        assert!(r1.draw_list.iter().all(|n| n.visual_id != v_back));
        let child_node = r1.draw_list.iter().find(|n| n.visual_id == v_child).unwrap();
        assert_eq!(child_node.world_bounds, DwmRect::new(520, 220, 130, 130));
        assert!((child_node.effective_opacity - 0.25).abs() < 1e-6);

        // Frame 2 with no changes produces zero dirty rects and zero pixels drawn.
        let r2 = comp.commit_frame();
        assert_eq!(r2.frame_index, 2);
        assert!(r2.dirty_rects.is_empty());
        assert_eq!(r2.pixels_drawn, 0);

        // Frame 3: move v_front off v_back; only old + new bounds of v_front are dirty,
        // and v_back is now visible (not culled).
        comp.visual_mut(v_front).unwrap().bounds = DwmRect::new(900, 50, 300, 300);
        comp.visual_mut(v_front).unwrap().dirty = true;
        let r3 = comp.commit_frame();
        assert_eq!(r3.culled_count, 0);
        assert!(r3.draw_list.iter().any(|n| n.visual_id == v_back));
        assert_eq!(r3.dirty_rects.len(), 2);
        assert!(r3.dirty_rects.contains(&DwmRect::new(50, 50, 300, 300)));
        assert!(r3.dirty_rects.contains(&DwmRect::new(900, 50, 300, 300)));
        assert_eq!(r3.pixels_drawn, 300 * 300 * 2);
    }

    #[test]
    fn dwm_def_window_proc_mouseup_only_drag_out_cancel_and_disabled() {
        let mut dm = CDesktopManager::new(WindowsEdition::Windows11, DwmRect::new(0, 0, 1920, 1080));
        let hwnd: HWND = 0x5001;
        dm.register_window(hwnd, DwmRect::new(100, 100, 600, 400), 1);

        let mut lres: LRESULT = 0;

        // Hover Close -> Hover state, no capture, no activation.
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSEMOVE, HTCLOSE as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Hover);
        assert_eq!(dm.windows[&hwnd].last_activated_caption_button, None);

        // Mousedown Close -> Pressed state, captured, NO activation on mousedown.
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCLBUTTONDOWN, HTCLOSE as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Pressed);
        assert_eq!(dm.windows[&hwnd].captured_caption_button, Some(HTCLOSE));
        assert_eq!(dm.windows[&hwnd].last_activated_caption_button, None);

        // Drag outside onto caption -> Pressed canceled; dragging onto Maximize does NOT hover Maximize.
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSEMOVE, HTCAPTION as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Normal);
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSEMOVE, HTMAXBUTTON as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Normal);
        assert_eq!(dm.windows[&hwnd].buttons.maximize, CaptionButtonState::Normal);

        // Release outside (over Maximize) -> fires NO action.
        assert!(!DwmDefWindowProc(&mut dm, hwnd, WM_NCLBUTTONUP, HTMAXBUTTON as WPARAM, 0, &mut lres));
        assert_eq!(lres, 0);
        assert_eq!(dm.windows[&hwnd].last_activated_caption_button, None);
        assert_eq!(dm.windows[&hwnd].buttons.maximize, CaptionButtonState::Hover);

        // Press Close -> drag out -> drag back -> release inside -> fires HTCLOSE.
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCLBUTTONDOWN, HTCLOSE as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Pressed);
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSEMOVE, HTCAPTION as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Normal);
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSEMOVE, HTCLOSE as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Pressed);
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCLBUTTONUP, HTCLOSE as WPARAM, 0, &mut lres));
        assert_eq!(lres, HTCLOSE);
        assert_eq!(dm.windows[&hwnd].last_activated_caption_button, Some(HTCLOSE));
        assert_eq!(dm.windows[&hwnd].buttons.close, CaptionButtonState::Hover);

        // Disabled button preserves Disabled state across move, down, up, and leave.
        dm.windows.get_mut(&hwnd).unwrap().buttons.minimize = CaptionButtonState::Disabled;
        assert!(DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSEMOVE, HTMINBUTTON as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.minimize, CaptionButtonState::Disabled);
        assert!(!DwmDefWindowProc(&mut dm, hwnd, WM_NCLBUTTONDOWN, HTMINBUTTON as WPARAM, 0, &mut lres));
        assert!(!DwmDefWindowProc(&mut dm, hwnd, WM_NCLBUTTONUP, HTMINBUTTON as WPARAM, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.minimize, CaptionButtonState::Disabled);
        assert!(!DwmDefWindowProc(&mut dm, hwnd, WM_NCMOUSELEAVE, 0, 0, &mut lres));
        assert_eq!(dm.windows[&hwnd].buttons.minimize, CaptionButtonState::Disabled);
    }
}
