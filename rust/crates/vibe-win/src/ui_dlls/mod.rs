//! UI, Theme, IME, OLE, and Shell Utility DLLs for vibeOS.
//!
//! Submodules:
//! - [`imm32`]: `imm32.dll` Input Method Manager (`ImmManager`, per-window `ImcContext`,
//!   composition/result strings, candidate lists, and `ImmNotifyIME`).
//! - [`dwmapi_uxtheme`]: `dwmapi.dll` Desktop Window Manager composition/attributes/thumbnails
//!   and `uxtheme.dll` Visual Styles (`Luna`, `Aero`, `Fluent`, `Mica` RGBA32 renderer).
//! - [`ole32_shlwapi`]: `ole32.dll` COM class factory, multi-format `IDataObject` clipboard,
//!   drag-and-drop negotiation, and `shlwapi.dll` path, URL, string, and registry utilities.
//!
//! Zero external crate dependencies; compiles cleanly for both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod dwmapi_uxtheme;
pub mod imm32;
pub mod ole32_shlwapi;

pub use dwmapi_uxtheme::{
    BP_CHECKBOX, BP_GROUPBOX, BP_PUSHBUTTON, BP_RADIOBUTTON, CS_ACTIVE, CS_DISABLED, CS_INACTIVE,
    DWM_BB_BLURREGION, DWM_BB_ENABLE, DWM_BB_TRANSITIONONMAXIMIZED, DWM_E_COMPOSITIONDISABLED,
    DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION, DWM_TNP_RECTSOURCE, DWM_TNP_SOURCECLIENTAREAONLY,
    DWM_TNP_VISIBLE, DWMWA_ALLOW_NCPAINT, DWMWA_BORDER_COLOR, DWMWA_CAPTION_BUTTON_BOUNDS,
    DWMWA_CAPTION_COLOR, DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_NCRENDERING_ENABLED,
    DWMWA_NCRENDERING_POLICY, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_TEXT_COLOR,
    DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_USE_IMMERSIVE_DARK_MODE,
    DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, DWMWA_WINDOW_CORNER_PREFERENCE, DwmApi,
    DwmAttributeValue, DwmBlurBehind, DwmNcRenderingPolicy, DwmSystemBackdropType,
    DwmThumbnailProperties, DwmThumbnailRecord, DwmTimingInfo, DwmWindowCornerPreference,
    DwmWindowState, E_HANDLE, E_PROP_ID_UNSUPPORTED, HTheme, HThumbnail, MENU_BARBACKGROUND,
    MENU_BARITEM, MENU_POPUPBACKGROUND, MENU_POPUPITEM, MENU_POPUPSEPARATOR, Margins, PBS_DEFAULTED,
    PBS_DISABLED, PBS_HOT, PBS_NORMAL, PBS_PRESSED, PP_BAR, PP_BARVERT, PP_CHUNK, PP_CHUNKVERT,
    PP_FILL, Rgba, RgbaSurface, SBP_ARROWBTN, SBP_LOWERTRACKHORZ, SBP_LOWERTRACKVERT,
    SBP_THUMBBTNHORZ, SBP_THUMBBTNVERT, SBP_UPPERTRACKHORZ, SBP_UPPERTRACKVERT, TABP_BODY,
    TABP_PANE, TABP_TABITEM, TABP_TABITEMLEFTEDGE, TABP_TABITEMRIGHTEDGE, TBP_BACKGROUNDBOTTOM,
    TBP_BACKGROUNDLEFT, TBP_BACKGROUNDRIGHT, TBP_BACKGROUNDTOP, TBP_SIZINGBARBOTTOM,
    TMT_ACCENTCOLORHINT, TMT_BORDERCOLOR, TMT_FILLCOLOR, TMT_GRADIENTCOLOR1, TMT_GRADIENTCOLOR2,
    TMT_TEXTCOLOR, ThemeClass, ThemeSize, UiRect, UiSize, UxThemeApi, VisualStyle, WP_CAPTION,
    WP_CLOSEBUTTON, WP_FRAMEBOTTOM, WP_FRAMELEFT, WP_FRAMERIGHT, WP_MAXBUTTON, WP_MINBUTTON,
    WP_SMALLCAPTION,
};
pub use imm32::{
    ATTR_CONVERTED, ATTR_FIXEDCONVERTED, ATTR_INPUT, ATTR_INPUT_ERROR, ATTR_TARGET_CONVERTED,
    ATTR_TARGET_NOTCONVERTED, CFS_CANDIDATEPOS, CFS_DEFAULT, CFS_EXCLUDE, CFS_FORCE_POSITION,
    CFS_POINT, CFS_RECT, CPS_CANCEL, CPS_COMPLETE, CPS_CONVERT, CPS_REVERT, CandidateForm,
    CandidateList, CompositionData, CompositionForm, GCS_COMPATTR, GCS_COMPCLAUSE,
    GCS_COMPREADATTR, GCS_COMPREADCLAUSE, GCS_COMPREADSTR, GCS_COMPSTR, GCS_CURSORPOS,
    GCS_DELTASTART, GCS_RESULTCLAUSE, GCS_RESULTREADCLAUSE, GCS_RESULTREADSTR, GCS_RESULTSTR,
    Himc, Hwnd, IME_CAND_CODE, IME_CAND_MEANING, IME_CAND_RADICAL, IME_CAND_READ, IME_CAND_STROKE,
    IME_CAND_UNKNOWN, IME_CMODE_ALPHANUMERIC, IME_CMODE_CHARCODE, IME_CMODE_FULLSHAPE,
    IME_CMODE_HANJACONVERT, IME_CMODE_KATAKANA, IME_CMODE_NATIVE, IME_CMODE_NOCONVERSION,
    IME_CMODE_ROMAN, IME_SMODE_AUTOMATIC, IME_SMODE_NONE, IME_SMODE_PHRASEPREDICT,
    IME_SMODE_PLAURALCLAUSE, IME_SMODE_SINGLECONVERT, IMN_CHANGECANDIDATE, IMN_CLOSECANDIDATE,
    IMN_CLOSESTATUSWINDOW, IMN_OPENCANDIDATE, IMN_OPENSTATUSWINDOW, IMN_SETCANDIDATEPOS,
    IMN_SETCOMPOSITIONWINDOW, IMN_SETCONVERSIONMODE, IMN_SETOPENSTATUS, IMN_SETSENTENCEMODE,
    ImcContext, ImmManager, ImmNotificationEvent, ImmPoint, ImmRect, NI_CHANGECANDIDATELIST,
    NI_CLOSECANDIDATE, NI_COMPOSITIONSTR, NI_FINALIZECONVERSIONRESULT, NI_IMEMENUSELECTED,
    NI_OPENCANDIDATE, NI_SELECTCANDIDATESTR, NI_SETCANDIDATE_PAGESIZE, NI_SETCANDIDATE_PAGESTART,
    SCS_CHANGEATTR, SCS_CHANGECLAUSE, SCS_QUERYREVERTSTRING, SCS_SETREVERTSTRING, SCS_SETSTR,
    WM_IME_COMPOSITION, WM_IME_ENDCOMPOSITION, WM_IME_NOTIFY, WM_IME_SETCONTEXT,
    WM_IME_STARTCOMPOSITION,
};
pub use ole32_shlwapi::{
    CF_BITMAP, CF_DIB, CF_DIBV5, CF_HDROP, CF_TEXT, CF_UNICODETEXT, CLSCTX_ALL,
    CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, CO_E_NOTINITIALIZED, ClassFactoryFn, ComInstance,
    DRAGDROP_E_ALREADYREGISTERED, DRAGDROP_E_NOTREGISTERED, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP,
    DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE, DROPEFFECT_NONE, DROPEFFECT_SCROLL,
    DV_E_FORMATETC, DataPayload, DragDropOutcome, DragDropStep, DropTarget, E_FAIL, E_INVALIDARG,
    E_NOINTERFACE, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, ERROR_UNSUPPORTED_TYPE, Guid, MK_ALT,
    MK_CONTROL, MK_LBUTTON, MK_RBUTTON, MK_SHIFT, Ole32Runtime, OleDataObject, REGCLS_MULTIPLEUSE,
    REGCLS_SINGLEUSE, REGDB_E_CLASSNOTREG, RRF_NOEXPAND, RRF_RT_ANY, RRF_RT_REG_BINARY,
    RRF_RT_REG_DWORD, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_MULTI_SZ, RRF_RT_REG_NONE, RRF_RT_REG_QWORD,
    RRF_RT_REG_SZ, RegValue, S_FALSE, S_OK, Shlwapi, URL_DONT_SIMPLIFY, URL_ESCAPE_SPACES_ONLY,
    URL_ESCAPE_UNSAFE, URL_UNESCAPE,
};

#[cfg(test)]
mod integration_tests {
    use super::*;
    use std::collections::BTreeMap;

    struct SimpleTextDropTarget {
        accepted: Vec<String>,
    }

    impl DropTarget for SimpleTextDropTarget {
        fn drag_enter(
            &mut self,
            data: &OleDataObject,
            _key_state: u32,
            _pt: (i32, i32),
            allowed_effects: u32,
        ) -> u32 {
            if data.query_get_data(CF_UNICODETEXT) {
                DROPEFFECT_COPY & allowed_effects
            } else {
                DROPEFFECT_NONE
            }
        }

        fn drag_over(&mut self, _key_state: u32, _pt: (i32, i32), allowed_effects: u32) -> u32 {
            DROPEFFECT_COPY & allowed_effects
        }

        fn drag_leave(&mut self) {}

        fn drop_data(
            &mut self,
            data: &OleDataObject,
            _key_state: u32,
            _pt: (i32, i32),
            allowed_effects: u32,
        ) -> u32 {
            if let Ok(DataPayload::UnicodeText(s)) = data.get_data(CF_UNICODETEXT) {
                self.accepted.push(s);
                DROPEFFECT_COPY & allowed_effects
            } else {
                DROPEFFECT_NONE
            }
        }
    }

    #[test]
    fn end_to_end_ime_dwm_uxtheme_ole_shlwapi_flow() {
        let hwnd: Hwnd = 0x9001;

        // 1. Configure DWM dark mode, Mica backdrop, and rounded corners for the window.
        let mut dwm = DwmApi::new();
        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                DwmAttributeValue::Bool(true)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                DwmAttributeValue::CornerPreference(DwmWindowCornerPreference::Round)
            ),
            S_OK
        );
        assert_eq!(
            dwm.dwm_set_window_attribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                DwmAttributeValue::BackdropType(DwmSystemBackdropType::MainWindow)
            ),
            S_OK
        );

        // 2. Render window caption and button in Mica dark mode using UxThemeApi.
        let mut ux = UxThemeApi::new(VisualStyle::Mica);
        ux.set_dark_mode(true);
        let h_win = ux.open_theme_data(hwnd, "WINDOW").unwrap();
        let h_btn = ux.open_theme_data(hwnd, "EXPLORER::BUTTON;BUTTON").unwrap();
        let mut fb = RgbaSurface::new(200, 80);
        assert_eq!(
            ux.draw_theme_background(
                h_win,
                &mut fb,
                WP_CAPTION,
                CS_ACTIVE,
                UiRect::new(0, 0, 200, 30),
                None
            ),
            S_OK
        );
        assert_eq!(
            ux.draw_theme_background(
                h_btn,
                &mut fb,
                BP_PUSHBUTTON,
                PBS_DEFAULTED,
                UiRect::new(16, 40, 110, 68),
                None
            ),
            S_OK
        );
        assert!(fb.non_zero_pixel_count() > 6000);
        assert_eq!(ux.close_theme_data(h_win), S_OK);
        assert_eq!(ux.close_theme_data(h_btn), S_OK);

        // 3. Compose text via IMM32 and commit it.
        let mut imm = ImmManager::new();
        let himc = imm.imm_get_context(hwnd).unwrap();
        assert!(imm.imm_set_open_status(himc, true));
        assert!(imm.imm_set_composition_string(himc, SCS_SETSTR, Some("東京"), Some("toukyou")));
        assert!(imm.imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_COMPLETE, 0));
        let committed = imm
            .imm_get_composition_string(himc, GCS_RESULTSTR)
            .unwrap()
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(committed, "東京");
        assert!(imm.imm_release_context(hwnd, himc));

        // 4. Put committed IME text onto OLE clipboard and drag-drop it onto hwnd.
        let mut ole = Ole32Runtime::new();
        assert_eq!(ole.ole_initialize(), S_OK);
        let clip = OleDataObject::from_text(committed.clone());
        assert_eq!(ole.ole_set_clipboard(Some(clip.clone())), S_OK);
        assert_eq!(
            ole.ole_get_clipboard()
                .unwrap()
                .unwrap()
                .get_data(CF_UNICODETEXT)
                .unwrap(),
            DataPayload::UnicodeText("東京".into())
        );
        assert_eq!(
            ole.register_drag_drop(hwnd, Box::new(SimpleTextDropTarget { accepted: Vec::new() })),
            S_OK
        );
        let drop_res = ole
            .do_drag_drop(
                &clip,
                DROPEFFECT_COPY,
                &[
                    DragDropStep::Move {
                        hwnd,
                        pt: (50, 50),
                        key_state: MK_LBUTTON,
                    },
                    DragDropStep::Drop {
                        hwnd,
                        pt: (50, 50),
                        key_state: 0,
                    },
                ],
            )
            .unwrap();
        assert_eq!(drop_res.hresult, DRAGDROP_S_DROP);
        assert_eq!(drop_res.effect, DROPEFFECT_COPY);

        // 5. Verify COM class registration + Shlwapi URL/Path/Registry helpers.
        let clsid = Guid::new(0x11223344, 0x5566, 0x7788, [1, 2, 3, 4, 5, 6, 7, 8]);
        let iid = Guid::new(0xAABBCCDD, 0x1122, 0x3344, [8, 7, 6, 5, 4, 3, 2, 1]);
        let cookie = ole
            .co_register_class_object(
                clsid,
                CLSCTX_ALL,
                REGCLS_MULTIPLEUSE,
                Box::new(move |req| {
                    Ok(ComInstance {
                        clsid,
                        iid: req,
                        interface_name: "IUnknown".into(),
                        properties: BTreeMap::new(),
                    })
                }),
            )
            .unwrap();
        assert_eq!(ole.co_create_instance(clsid, iid).unwrap().clsid, clsid);
        assert_eq!(ole.co_revoke_class_object(cookie), S_OK);

        let full_path = Shlwapi::path_combine(r"C:\vibeOS\apps", r"..\themes\mica.msstyles");
        assert_eq!(full_path, r"C:\vibeOS\themes\mica.msstyles");
        assert_eq!(Shlwapi::path_find_extension(&full_path), ".msstyles");
        assert!(Shlwapi::path_match_spec(
            Shlwapi::path_find_file_name(&full_path),
            "*.theme;*.msstyles"
        ));
        assert_eq!(
            Shlwapi::url_combine("https://vibeos.local/docs/intro.html", "../api/ui.html", 0)
                .unwrap(),
            "https://vibeos.local/api/ui.html"
        );
        assert_eq!(Shlwapi::str_format_byte_size(2 * 1024 * 1024 * 1024), "2.00 GB");
    }
}
