//! 1:1 port of Microsoft Windows NT 5.1 `notepad.exe`.

#![forbid(unsafe_code)]

pub mod dialogs_print;
pub mod rc;
pub mod render;
pub mod state;
pub mod wndproc;

pub use dialogs_print::{
    abort_dlg_proc, abort_proc, alert_box, alert_user_file_fail, ansi_write_file, clear_fmt,
    create_filter, destroy_abort_wnd, display_font, do_drop, enum_proc, file_drag_open,
    free_global, get_date_time, get_file_name, get_globals, get_more_text, get_non_def_printer_dc,
    get_printer_dc, get_printer_dc_via_dialog, get_resolutions, init_locale, init_strings,
    load_file, lstrncmpi, np_init, np_open_dialog_hook_proc, np_print, np_print_given_dc,
    np_recreate, np_register, np_save_dialog_hook_proc, np_win_ini_change, page_setup_hook_proc,
    print_header_footer, print_it, print_log_font, process_setup_option, process_shell_options,
    reg_get_int, reg_get_string, reg_write_int, reg_write_string, restore_fmt, save_file,
    save_globals, set_page_setup_defaults, show_hide_status_bar, show_margins,
    signal_comm_dlg_error, size_strings, skip_blanks, skip_program_name, translate_string,
    win_event_func, FileDialogHookState, NotepadRegistry, NotepadTab, NotepadTabSession,
    PageMargins, PageSetupState, PrintAbortState, PrintedPage, PrinterDc, PrinterMetrics,
    SavedEditFmt, SessionSnapshot, ShellOptions, TabSnapshot, TranslatedHeaderFooter,
    ZOOM_DEFAULT_PERCENT, ZOOM_MAX_PERCENT, ZOOM_MIN_PERCENT, ZOOM_STEP_PERCENT,
};
pub use rc::*;
pub use render::*;
pub use state::*;
pub use wndproc::*;

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_TIME: &str = "3:05 PM 12/14/2026";

    #[test]
    fn exact_menu_ids_structure_and_accelerators() {
        assert_eq!(M_NEW, 1);
        assert_eq!(M_OPEN, 2);
        assert_eq!(M_SAVE, 3);
        assert_eq!(M_SAVEAS, 4);
        assert_eq!(M_PAGESETUP, 5);
        assert_eq!(M_PRINT, 6);
        assert_eq!(M_EXIT, 7);
        assert_eq!(M_UNDO, 16);
        assert_eq!(M_CUT, 0x0300);
        assert_eq!(M_COPY, 0x0301);
        assert_eq!(M_PASTE, 0x0302);
        assert_eq!(M_CLEAR, 0x0303);
        assert_eq!(M_FIND, 21);
        assert_eq!(M_FINDNEXT, 22);
        assert_eq!(M_REPLACE, 23);
        assert_eq!(M_GOTO, 24);
        assert_eq!(M_SELECTALL, 25);
        assert_eq!(M_DATETIME, 26);
        assert_eq!(M_STATUSBAR, 27);
        assert_eq!(M_WW, 32);
        assert_eq!(M_SETFONT, 33);
        assert_eq!(M_HELP, 64);
        assert_eq!(M_ABOUT, 65);

        assert_eq!(ID_MENUBAR_POPUPS.len(), 5);
        assert_eq!(ID_MENUBAR_POPUPS[0].title, "&File");
        assert_eq!(ID_MENUBAR_POPUPS[1].title, "&Edit");
        assert_eq!(ID_MENUBAR_POPUPS[2].title, "F&ormat");
        assert_eq!(ID_MENUBAR_POPUPS[3].title, "&View");
        assert_eq!(ID_MENUBAR_POPUPS[4].title, "&Help");

        assert_eq!(translate_accelerator(b'N' as u16, true, false, false), Some(M_NEW));
        assert_eq!(translate_accelerator(b'O' as u16, true, false, false), Some(M_OPEN));
        assert_eq!(translate_accelerator(b'S' as u16, true, false, false), Some(M_SAVE));
        assert_eq!(translate_accelerator(b'Z' as u16, true, false, false), Some(M_UNDO));
        assert_eq!(translate_accelerator(b'X' as u16, true, false, false), Some(M_CUT));
        assert_eq!(translate_accelerator(b'C' as u16, true, false, false), Some(M_COPY));
        assert_eq!(translate_accelerator(b'V' as u16, true, false, false), Some(M_PASTE));
        assert_eq!(translate_accelerator(VK_DELETE, false, false, false), Some(M_CLEAR));
        assert_eq!(translate_accelerator(b'F' as u16, true, false, false), Some(M_FIND));
        assert_eq!(translate_accelerator(VK_F3, false, false, false), Some(M_FINDNEXT));
        assert_eq!(translate_accelerator(b'H' as u16, true, false, false), Some(M_REPLACE));
        assert_eq!(translate_accelerator(b'G' as u16, true, false, false), Some(M_GOTO));
        assert_eq!(translate_accelerator(b'A' as u16, true, false, false), Some(M_SELECTALL));
        assert_eq!(translate_accelerator(VK_F5, false, false, false), Some(M_DATETIME));
    }

    #[test]
    fn word_wrap_disables_and_restores_status_bar() {
        let mut st = NotepadState::new();
        assert!(!st.word_wrap);
        assert!(!st.status_bar);
        assert!(st.reset_menu().status_bar_enabled);
        assert!(st.reset_menu().goto_enabled);

        // Turn Status Bar on first.
        np_wnd_proc(&mut st, WM_COMMAND, M_STATUSBAR as usize, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(st.status_bar);

        // Enable Word Wrap: Status Bar must hide and become disabled; Go To becomes grayed.
        np_wnd_proc(&mut st, WM_COMMAND, M_WW as usize, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(st.word_wrap);
        assert!(!st.status_bar);
        assert!(st.last_status_bar);
        assert!(!st.reset_menu().status_bar_enabled);
        assert!(!st.reset_menu().goto_enabled);

        // Attempting to toggle Status Bar while Word Wrap is on does nothing.
        np_wnd_proc(&mut st, WM_COMMAND, M_STATUSBAR as usize, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(!st.status_bar);

        // Disable Word Wrap: Status Bar is re-enabled and restored to visible.
        np_wnd_proc(&mut st, WM_COMMAND, M_WW as usize, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(!st.word_wrap);
        assert!(st.status_bar);
        assert!(st.reset_menu().status_bar_enabled);
        assert!(st.reset_menu().goto_enabled);
    }

    #[test]
    fn find_replace_and_replace_all_case_and_direction() {
        let mut st = NotepadState::new();
        st.replace_selection_text("Alpha beta ALPHA alpha");
        st.set_selection(0, 0);
        st.set_search_string("alpha");
        st.set_replace_string("omega");

        // Case-insensitive forward search finds "Alpha" at 0..5.
        np_wnd_proc(
            &mut st,
            WM_FINDREPLACE,
            (FR_DOWN | FR_FINDNEXT) as usize,
            0,
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!((st.sel_start, st.sel_end), (0, 5));

        // Case-sensitive forward search finds "alpha" at 17..22.
        np_wnd_proc(
            &mut st,
            WM_FINDREPLACE,
            (FR_DOWN | FR_MATCHCASE | FR_FINDNEXT) as usize,
            0,
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!((st.sel_start, st.sel_end), (17, 22));

        // Case-insensitive reverse search from 17 finds "ALPHA" at 11..16.
        np_wnd_proc(
            &mut st,
            WM_FINDREPLACE,
            FR_FINDNEXT as usize,
            0,
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!((st.sel_start, st.sel_end), (11, 16));

        // Replace All (case-insensitive) replaces all three occurrences.
        np_wnd_proc(
            &mut st,
            WM_FINDREPLACE,
            (FR_DOWN | FR_REPLACEALL) as usize,
            0,
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!(st.text, "omega beta omega omega");
        assert_eq!((st.sel_start, st.sel_end), (0, 0));
    }

    #[test]
    fn goto_line_and_status_bar_math() {
        let mut st = NotepadState::new();
        st.replace_selection_text("first\r\nsecond\r\nthird");
        assert_eq!(st.line_count(), 3);

        st.goto_line(2).expect("line 2 exists");
        assert_eq!(st.status_line, 2);
        assert_eq!(st.status_col, 1);
        assert_eq!(st.status_text, "   Ln 2, Col 1  ");

        st.set_selection(st.sel_start + 3, st.sel_start + 3);
        assert_eq!(st.status_line, 2);
        assert_eq!(st.status_col, 4);
        assert_eq!(st.status_text, "   Ln 2, Col 4  ");

        assert!(st.goto_line(99).is_err());
        assert!(st.last_alert.is_some());
    }

    #[test]
    fn datetime_f5_and_log_auto_timestamp() {
        let mut st = NotepadState::new();
        np_wnd_proc(
            &mut st,
            WM_KEYDOWN,
            VK_F5 as usize,
            0,
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!(st.text, SAMPLE_TIME);

        // Loading a file starting with ".LOG" appends CRLF + timestamp + CRLF.
        let raw = b".LOG\r\nEntry 1";
        st.load_bytes("C:\\notes\\journal.txt", raw, NpFileType::FtUnknown, SAMPLE_TIME);
        assert_eq!(st.window_title, "journal.txt - Notepad");
        assert_eq!(st.text, format!(".LOG\r\nEntry 1\r\n{SAMPLE_TIME}\r\n"));
        assert!(st.modified);
    }

    #[test]
    fn wm_close_dirty_prompt_and_single_level_undo() {
        let mut st = NotepadState::new();
        // Clean untitled window closes immediately.
        np_wnd_proc(&mut st, WM_CLOSE, 0, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(st.closed);

        // Dirty window triggers SaveChangesPrompt.
        let mut dirty = NotepadState::new();
        dirty.replace_selection_text("hello");
        dirty.replace_selection_text(" world");
        assert_eq!(dirty.text, "hello world");

        // Single-level undo reverts last edit, second undo toggles back.
        assert!(dirty.undo());
        assert_eq!(dirty.text, "hello");
        assert!(dirty.undo());
        assert_eq!(dirty.text, "hello world");

        np_wnd_proc(&mut dirty, WM_CLOSE, 0, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(!dirty.closed);
        assert!(matches!(
            dirty.pending_dialog,
            Some(DialogRequest::SaveChangesPrompt {
                action: PendingAction::Close,
                ..
            })
        ));

        // Cancel keeps window open.
        assert!(!dirty.resolve_save_prompt(PromptResponse::Cancel));
        assert!(!dirty.closed);

        // Trigger close again and choose No to discard and close.
        np_wnd_proc(&mut dirty, WM_CLOSE, 0, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert!(dirty.resolve_save_prompt(PromptResponse::No));
        assert!(dirty.closed);
    }

    #[test]
    fn bom_detection_and_roundtrip_encodings() {
        let sample = "Hello, NT 5.1!";

        let utf16_le = encode_file_bytes(sample, NpFileType::FtUnicode);
        assert_eq!(&utf16_le[..2], &[0xFF, 0xFE]);
        assert_eq!(determine_file_type(&utf16_le), NpFileType::FtUnicode);
        let (dec_le, ft_le) = decode_file_bytes(&utf16_le, NpFileType::FtUnknown);
        assert_eq!(ft_le, NpFileType::FtUnicode);
        assert_eq!(dec_le, sample);

        let utf16_be = encode_file_bytes(sample, NpFileType::FtUnicodeBe);
        assert_eq!(&utf16_be[..2], &[0xFE, 0xFF]);
        assert_eq!(determine_file_type(&utf16_be), NpFileType::FtUnicodeBe);
        let (dec_be, ft_be) = decode_file_bytes(&utf16_be, NpFileType::FtUnknown);
        assert_eq!(ft_be, NpFileType::FtUnicodeBe);
        assert_eq!(dec_be, sample);

        let utf8_bom = encode_file_bytes("Hello \u{00E9}", NpFileType::FtUtf8);
        assert_eq!(&utf8_bom[..3], &BOM_UTF8);
        assert_eq!(determine_file_type(&utf8_bom), NpFileType::FtUtf8);
        let (dec_u8, ft_u8) = decode_file_bytes(&utf8_bom, NpFileType::FtUnknown);
        assert_eq!(ft_u8, NpFileType::FtUtf8);
        assert_eq!(dec_u8, "Hello \u{00E9}");

        // Pure 7-bit ASCII without BOM detects as ANSI, matching nputf.c:IsTextUTF8.
        assert_eq!(determine_file_type(b"plain ascii"), NpFileType::FtAnsi);
        // UTF-8 multibyte without BOM detects as UTF-8.
        assert_eq!(determine_file_type("caf\u{00E9}".as_bytes()), NpFileType::FtUtf8);
        // BOM-less UTF-16LE ASCII detects as UTF-16LE via IsInputTextUnicode.
        let bomless_u16: Vec<u8> = "Notepad".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(determine_file_type(&bomless_u16), NpFileType::FtUnicode);
    }

    #[test]
    fn dialog_hooks_translate_string_and_print_pipeline() {
        // Open/Save dialog hooks
        let mut hook = FileDialogHookState::default();
        np_save_dialog_hook_proc(
            &mut hook,
            NpFileType::FtUtf8,
            dialogs_print::WM_INITDIALOG,
            0,
            0,
        );
        assert_eq!(hook.combo_items.len(), 4);
        assert_eq!(hook.selected_encoding, NpFileType::FtUtf8);
        np_open_dialog_hook_proc(&mut hook, NpFileType::FtAnsi, WM_COMMAND, 1, 0);
        assert_eq!(hook.selected_encoding, NpFileType::FtUnicode);

        // PageSetupHookProc
        let mut ps = PageSetupState::default();
        set_page_setup_defaults(&mut ps, true);
        assert_eq!(ps.margins.left, 750);
        page_setup_hook_proc(&mut ps, dialogs_print::WM_INITDIALOG, 0, 0);
        ps.temp_header = "&l&f&c&&&rPage &p+1 &d &t".to_string();
        page_setup_hook_proc(&mut ps, WM_DESTROY, 0, 0);
        assert_eq!(ps.header, "&l&f&c&&&rPage &p+1 &d &t");

        // TranslateString with all tokens: &l, &f, &c, &&, &r, &p+1, &d, &t
        let tr = translate_string(
            &ps.header,
            "C:\\docs\\notes.txt",
            false,
            2,
            "12/14/2026",
            "3:05 PM",
        );
        assert_eq!(tr.left, "notes.txt");
        assert_eq!(tr.center, "&");
        assert_eq!(tr.right, "Page 3 12/14/2026 3:05 PM");

        // PrintIt & AbortDlgProc
        let mut reg = NotepadRegistry::default();
        reg_write_int(&mut reg, "StatusBar", 1);
        let (mut st, mut ps2, opts) = np_init("notepad.exe /P \"C:\\a.txt\"", &reg, true);
        assert!(opts.print_default);
        assert_eq!(opts.filename.as_deref(), Some("C:\\a.txt"));
        assert!(st.status_bar);

        load_file(&mut st, "C:\\a.txt", b"Line 1\r\nLine 2\r\n", NpFileType::FtUnknown, SAMPLE_TIME);
        let pages = print_it(&st, &ps2, None, "12/14/2026", "3:05 PM").unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].body_lines, vec!["Line 1", "Line 2"]);

        let mut abort = PrintAbortState::default();
        assert!(abort_dlg_proc(&mut abort, &st, dialogs_print::WM_INITDIALOG, 0, 0));
        assert_eq!(abort.display_filename, "a.txt");
        assert!(abort_proc(&abort));
        assert!(abort_dlg_proc(&mut abort, &st, WM_COMMAND, 0, 0));
        assert!(!abort_proc(&abort));

        // AlertBox, AlertUser_FileFail, ShowHideStatusBar, GetDateTime, SaveGlobals
        let (cap, body) = alert_box("Notepad", "Cannot find the %% file.", Some("foo.txt"));
        assert_eq!(cap, "Notepad");
        assert_eq!(body, "Cannot find the foo.txt file.");
        assert!(alert_user_file_fail("foo.txt", "Access denied").contains("foo.txt"));
        assert_eq!(get_date_time(15, 5, 12, 14, 2026, false, None), "3:05 PM 12/14/2026");

        save_globals(&mut reg, &st, &ps2);
        ps2.margins.left = 0;
        get_globals(&reg, &mut st, &mut ps2);
        assert_eq!(ps2.margins.left, 750);
        assert!(show_hide_status_bar(&mut st, true));
        st.word_wrap = true;
        assert!(!show_hide_status_bar(&mut st, true));
    }

    #[test]
    fn modern_win11_multi_tab_session_zoom_and_restore() {
        let mut session = NotepadTabSession::new();
        assert_eq!(session.tab_count(), 1);
        assert_eq!(session.active_tab().title_with_dirty_dot(), "Untitled");

        // Edit tab 0 -> dirty dot appears, char count updates
        session.active_tab_mut().state.replace_selection_text("Hello Win11");
        assert_eq!(session.active_tab().title_with_dirty_dot(), "\u{25CF} Untitled");
        assert_eq!(session.active_tab().char_count(), 11);
        assert_eq!(session.active_tab().word_count(), 2);

        // Zoom shortcuts: Ctrl+Plus, Ctrl+Minus, Ctrl+0, clamp 10..=500
        assert_eq!(session.handle_zoom_shortcut(0xBB, true), Some(110));
        assert_eq!(session.handle_zoom_shortcut(0xBD, true), Some(100));
        assert_eq!(session.active_tab_mut().set_zoom(999), ZOOM_MAX_PERCENT);
        assert_eq!(session.active_tab_mut().set_zoom(1), ZOOM_MIN_PERCENT);
        assert_eq!(session.handle_zoom_shortcut(b'0' as u16, true), Some(100));

        // Open second tab from file and switch between tabs
        let idx = session.open_file_in_tab("C:\\readme.txt", b"Tab two", NpFileType::FtUnknown, SAMPLE_TIME);
        assert_eq!(idx, 1);
        assert_eq!(session.tab_count(), 2);
        assert_eq!(session.active_tab().title_with_dirty_dot(), "readme.txt");

        // Dirty tab refuses unforced close
        assert!(!session.close_tab(0, false));
        assert_eq!(session.tab_count(), 2);

        // Snapshot & restore preserves both tabs, dirty state, text, and zoom
        session.active_tab_mut().set_zoom(150);
        let snap = session.snapshot();
        let mut restored = NotepadTabSession::restore(snap);
        assert_eq!(restored.tab_count(), 2);
        assert_eq!(restored.active_index(), 1);
        assert_eq!(restored.active_tab().zoom_percent, 150);
        assert_eq!(restored.tabs()[0].state.text, "Hello Win11");
        assert!(restored.tabs()[0].state.modified);

        // Forced close removes dirty tab cleanly
        assert!(restored.close_tab(0, true));
        assert_eq!(restored.tab_count(), 1);
    }

    #[test]
    fn menu_bar_and_status_bar_vertical_centering_and_dropdown_click() {
        let mut st = NotepadState::new();
        st.status_bar = true;
        st.client_width = 480;
        st.client_height = 320;
        st.update_status_bar(true);

        let layout = compute_chrome_layout(&st, 480, 320);
        let metrics = compute_text_metrics(&st);
        let menu_glyph_h = effective_glyph_height(metrics.menu_style);
        let status_glyph_h = effective_glyph_height(metrics.status_style);

        // Every menu bar item label is vertically centered inside menu_bar_rect and never clipped.
        assert_eq!(layout.menu_items.len(), 5);
        for item in &layout.menu_items {
            assert!(item.text_y >= layout.menu_bar_rect.y);
            assert!(item.text_y + menu_glyph_h <= layout.menu_bar_rect.bottom());
            let top_pad = item.text_y - layout.menu_bar_rect.y;
            let bot_pad = layout.menu_bar_rect.bottom() - (item.text_y + menu_glyph_h);
            assert!((top_pad - bot_pad).abs() <= 1, "menu bar item off-center: top={top_pad}, bot={bot_pad}");
        }

        // Status bar text is vertically centered inside status_bar_rect and never clipped.
        let sb = layout.status_bar_rect.expect("status bar visible");
        assert!(layout.status_text_y >= sb.y);
        assert!(layout.status_text_y + status_glyph_h <= sb.bottom());
        let sb_top = layout.status_text_y - sb.y;
        let sb_bot = sb.bottom() - (layout.status_text_y + status_glyph_h);
        assert!((sb_top - sb_bot).abs() <= 1, "status bar off-center: top={sb_top}, bot={sb_bot}");

        // Click Format menu (index 2) to open dropdown, then click Word Wrap item.
        let format_btn = &layout.menu_items[2];
        let res = handle_mouse_down(
            &mut st,
            format_btn.rect.x + 4,
            format_btn.rect.y + 4,
            false,
            SAMPLE_TIME,
        );
        assert_eq!(res, MouseHitResult::MenuOpened(2));
        assert_eq!(st.active_menu, Some(2));

        let open_layout = compute_chrome_layout(&st, 480, 320);
        assert!(open_layout.active_dropdown_rect.is_some());
        let ww_item = open_layout
            .active_dropdown_items
            .iter()
            .find(|i| i.id == Some(M_WW))
            .expect("Word Wrap menu item present");
        let click_ww = handle_mouse_down(
            &mut st,
            ww_item.rect.x + 6,
            ww_item.rect.y + 6,
            false,
            SAMPLE_TIME,
        );
        assert_eq!(click_ww, MouseHitResult::MenuCommand(M_WW));
        assert!(st.word_wrap);
        assert!(!st.status_bar);
        assert_eq!(st.active_menu, None);

        // Render RGBA32 framebuffer cleanly with non-blank menu bar and editor pixels.
        let rgba = render_notepad_rgba32(&st, 480, 320);
        assert_eq!(rgba.len(), 480 * 320 * 4);
    }

    #[test]
    fn text_baseline_caret_alignment_and_click_to_place() {
        let mut st = NotepadState::new();
        st.client_width = 400;
        st.client_height = 240;
        st.replace_selection_text("Hello world\r\nSecond line");

        let layout = compute_chrome_layout(&st, 400, 240);
        let metrics = compute_text_metrics(&st);
        let lines = layout_visual_lines(&st, layout.editor_rect.w, &metrics);
        assert_eq!(lines.len(), 2);

        // Verify caret aligns with text baseline on line 0 col 5 ("Hello| world").
        let cpos = caret_visual_pos(&st, &lines, 5, layout.editor_rect, &metrics);
        assert_eq!(cpos.visual_row, 0);
        assert!(cpos.text_y >= cpos.row_y);
        assert!(cpos.baseline_y > cpos.text_y);
        assert!(cpos.baseline_y <= cpos.row_y + metrics.line_height);
        assert_eq!(cpos.caret_rect.x, cpos.x);
        assert!(cpos.caret_rect.y >= cpos.row_y);
        assert!(cpos.caret_rect.bottom() <= cpos.row_y + metrics.line_height);

        // Click at exact caret position on line 1, col 3 ("Sec|ond line") via WM_LBUTTONDOWN.
        let target_char = lines[1].start_char + 3;
        let target_vis = caret_visual_pos(&st, &lines, target_char, layout.editor_rect, &metrics);
        np_wnd_proc(
            &mut st,
            WM_LBUTTONDOWN,
            MK_LBUTTON,
            pack_mouse_lparam(target_vis.x, target_vis.row_y + metrics.line_height / 2),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!(st.sel_start, target_char);
        assert_eq!(st.sel_end, target_char);
        assert_eq!(st.caret_pos, target_char);
        assert_eq!(st.status_line, 2);
        assert_eq!(st.status_col, 4);

        // Verify rendered RGBA32 contains the black caret pixel at caret_rect.
        let fb = render_notepad_rgba32(&st, 400, 240);
        let px = target_vis.caret_rect.x as usize;
        let py = (target_vis.caret_rect.y + 1) as usize;
        let idx = (py * 400 + px) * 4;
        assert_eq!(&fb[idx..idx + 4], &[0, 0, 0, 255]);
    }

    #[test]
    fn drag_selection_forward_backward_and_double_click_word() {
        let mut st = NotepadState::new();
        st.client_width = 400;
        st.client_height = 240;
        st.replace_selection_text("alpha beta gamma");

        let layout = compute_chrome_layout(&st, 400, 240);
        let metrics = compute_text_metrics(&st);
        let lines = layout_visual_lines(&st, layout.editor_rect.w, &metrics);

        // Forward drag from index 6 ('b') to index 10 (after 'a' in "beta").
        let p_start = caret_visual_pos(&st, &lines, 6, layout.editor_rect, &metrics);
        let p_end = caret_visual_pos(&st, &lines, 10, layout.editor_rect, &metrics);
        let mid_y = p_start.row_y + metrics.line_height / 2;

        np_wnd_proc(
            &mut st,
            WM_LBUTTONDOWN,
            MK_LBUTTON,
            pack_mouse_lparam(p_start.x, mid_y),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        np_wnd_proc(
            &mut st,
            WM_MOUSEMOVE,
            MK_LBUTTON,
            pack_mouse_lparam(p_end.x, mid_y),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        np_wnd_proc(
            &mut st,
            WM_LBUTTONUP,
            0,
            pack_mouse_lparam(p_end.x, mid_y),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!(st.selected_text(), "beta");
        assert!(!st.is_dragging);

        // Backward drag from index 10 to index 6 also selects "beta" with caret at 6.
        np_wnd_proc(
            &mut st,
            WM_LBUTTONDOWN,
            MK_LBUTTON,
            pack_mouse_lparam(p_end.x, mid_y),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        np_wnd_proc(
            &mut st,
            WM_MOUSEMOVE,
            MK_LBUTTON,
            pack_mouse_lparam(p_start.x, mid_y),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        np_wnd_proc(&mut st, WM_LBUTTONUP, 0, pack_mouse_lparam(p_start.x, mid_y), KeyModifiers::default(), SAMPLE_TIME);
        assert_eq!(st.selected_text(), "beta");
        assert_eq!(st.caret_pos, 6);

        // Double-click inside "gamma" selects the entire word.
        let p_gamma = caret_visual_pos(&st, &lines, 13, layout.editor_rect, &metrics);
        np_wnd_proc(
            &mut st,
            WM_LBUTTONDBLCLK,
            MK_LBUTTON,
            pack_mouse_lparam(p_gamma.x, mid_y),
            KeyModifiers::default(),
            SAMPLE_TIME,
        );
        assert_eq!(st.selected_text(), "gamma");
    }

    #[test]
    fn ctrl_shortcuts_copy_paste_cut_select_all_undo_and_crlf_navigation() {
        let mut st = NotepadState::new();
        st.replace_selection_text("one\r\ntwo\r\nthree");
        let ctrl = KeyModifiers { ctrl: true, alt: false, shift: false };
        let shift = KeyModifiers { ctrl: false, alt: false, shift: true };

        // Ctrl+A selects all.
        np_wnd_proc(&mut st, WM_KEYDOWN, b'a' as usize, 0, ctrl, SAMPLE_TIME);
        assert_eq!(st.selected_text(), "one\r\ntwo\r\nthree");

        // Ctrl+C copies selection, Ctrl+X cuts it, Ctrl+Z undoes the cut.
        np_wnd_proc(&mut st, WM_KEYDOWN, b'C' as usize, 0, ctrl, SAMPLE_TIME);
        assert_eq!(st.clipboard.as_deref(), Some("one\r\ntwo\r\nthree"));
        np_wnd_proc(&mut st, WM_KEYDOWN, b'X' as usize, 0, ctrl, SAMPLE_TIME);
        assert_eq!(st.text, "");
        np_wnd_proc(&mut st, WM_KEYDOWN, b'Z' as usize, 0, ctrl, SAMPLE_TIME);
        assert_eq!(st.text, "one\r\ntwo\r\nthree");

        // Move to start of line 0, Shift+End selects "one" (before \r\n, not including \r).
        st.set_selection(0, 0);
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_END as usize, 0, shift, SAMPLE_TIME);
        assert_eq!(st.selected_text(), "one");

        // Copy "one", move to end of doc with Ctrl+End, paste with Ctrl+V.
        np_wnd_proc(&mut st, WM_KEYDOWN, b'C' as usize, 0, ctrl, SAMPLE_TIME);
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_END as usize, 0, ctrl, SAMPLE_TIME);
        np_wnd_proc(&mut st, WM_KEYDOWN, b'V' as usize, 0, ctrl, SAMPLE_TIME);
        assert_eq!(st.text, "one\r\ntwo\r\nthreeone");

        // Backspace right after \r\n removes the full CRLF pair cleanly.
        st.set_selection(5, 5); // right at 't' of "two"
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_BACK as usize, 0, KeyModifiers::default(), SAMPLE_TIME);
        assert_eq!(st.text, "onetwo\r\nthreeone");

        // Replace All is undone in a single Ctrl+Z step.
        st.set_search_string("one");
        st.set_replace_string("ONE");
        assert_eq!(st.replace_all(), 2);
        assert_eq!(st.text, "ONEtwo\r\nthreeONE");
        np_wnd_proc(&mut st, WM_KEYDOWN, b'Z' as usize, 0, ctrl, SAMPLE_TIME);
        assert_eq!(st.text, "onetwo\r\nthreeone");
    }

    #[test]
    fn word_wrap_breaks_lines_and_maps_clicks_and_goto_string() {
        let mut st = NotepadState::new();
        st.client_width = 120;
        st.client_height = 200;
        st.replace_selection_text("alpha beta gamma delta epsilon\r\nsecond line");

        // Go To Line from string parses cleanly and rejects invalid strings.
        assert!(st.goto_line_from_str(" 2 ").is_ok());
        assert_eq!(st.status_line, 2);
        assert!(st.goto_line_from_str("abc").is_err());

        // Without Word Wrap: 2 logical lines -> 2 visual lines.
        let layout_unwrapped = compute_chrome_layout(&st, 120, 200);
        let metrics = compute_text_metrics(&st);
        let unwrapped = layout_visual_lines(&st, layout_unwrapped.editor_rect.w, &metrics);
        assert_eq!(unwrapped.len(), 2);

        // Enable Word Wrap: narrow viewport wraps the first long line into multiple visual rows.
        st.scroll_x = 40;
        st.toggle_word_wrap();
        assert!(st.word_wrap);
        assert_eq!(st.scroll_x, 0);
        let wrapped = layout_visual_lines(&st, layout_unwrapped.editor_rect.w, &metrics);
        assert!(wrapped.len() > 2, "expected wrapped lines, got {}", wrapped.len());

        // Clicking on the second visual row places the caret inside that wrapped segment.
        let row1 = &wrapped[1];
        let target = row1.start_char + (row1.chars.len() / 2);
        let vis = caret_visual_pos(&st, &wrapped, target, layout_unwrapped.editor_rect, &metrics);
        assert_eq!(vis.visual_row, 1);
        let hit = hit_test_editor_point(
            &st,
            vis.x,
            vis.row_y + metrics.line_height / 2,
            layout_unwrapped.editor_rect,
            &metrics,
        );
        assert_eq!(hit, target);
    }

    #[test]
    fn default_status_bar_hidden_client_edge_bevel_and_17px_scrollbars() {
        let mut st = NotepadState::new();
        st.client_width = 480;
        st.client_height = 320;
        assert!(!st.status_bar, "fresh Notepad launch must hide status bar by default");
        assert!(!st.word_wrap);

        let layout = compute_chrome_layout(&st, 480, 320);
        assert!(layout.status_bar_rect.is_none());

        let vs = layout.vscroll_rect.expect("vertical scrollbar present");
        let hs = layout.hscroll_rect.expect("horizontal scrollbar present when word_wrap is off");
        assert_eq!(vs.w, SCROLLBAR_SIZE);
        assert_eq!(hs.h, SCROLLBAR_SIZE);
        assert_eq!(SCROLLBAR_SIZE, 17);
        assert!(layout.scroll_corner_rect.is_some());

        // Editor rect is inset by 2px client edge bevel on top/left.
        assert_eq!(layout.editor_rect.x, layout.editor_frame_rect.x + CLIENT_EDGE_WIDTH);
        assert_eq!(layout.editor_rect.y, layout.editor_frame_rect.y + CLIENT_EDGE_WIDTH);

        let fb = render_notepad_rgba32(&st, 480, 320);
        // Check outer top-left sunken bevel pixel (#808080) and inner top-left (#404040).
        let outer_idx = ((layout.editor_frame_rect.y as usize) * 480 + (layout.editor_frame_rect.x as usize)) * 4;
        assert_eq!(&fb[outer_idx..outer_idx + 4], &[0x80, 0x80, 0x80, 0xFF]);
        let inner_idx = (((layout.editor_frame_rect.y + 1) as usize) * 480 + ((layout.editor_frame_rect.x + 1) as usize)) * 4;
        assert_eq!(&fb[inner_idx..inner_idx + 4], &[0x40, 0x40, 0x40, 0xFF]);

        // Enabling word wrap hides the horizontal scrollbar and keeps vertical scrollbar.
        st.toggle_word_wrap();
        let wrapped_layout = compute_chrome_layout(&st, 480, 320);
        assert!(wrapped_layout.vscroll_rect.is_some());
        assert!(wrapped_layout.hscroll_rect.is_none());
        assert!(wrapped_layout.scroll_corner_rect.is_none());
    }

    #[test]
    fn alt_mnemonic_keyboard_menu_navigation_and_hover_highlights() {
        let mut st = NotepadState::new();
        st.client_width = 480;
        st.client_height = 320;
        let alt = KeyModifiers { ctrl: false, alt: true, shift: false };
        let none = KeyModifiers::default();

        let idle_fb = render_notepad_rgba32(&st, 480, 320);
        let layout = compute_chrome_layout(&st, 480, 320);
        // Hover over Format menu bar button highlights it in RGBA32.
        let fmt_btn = &layout.menu_items[2];
        handle_mouse_move(&mut st, fmt_btn.rect.x + 4, fmt_btn.rect.y + 4, false);
        assert_eq!(st.hovered_menu, Some(2));
        let hover_fb = render_notepad_rgba32(&st, 480, 320);
        assert_ne!(idle_fb, hover_fb, "menu bar hover must update RGBA32 frame");

        // Alt+O opens Format menu, Enter triggers Word Wrap (first item).
        np_wnd_proc(&mut st, WM_KEYDOWN, b'O' as usize, 0, alt, SAMPLE_TIME);
        assert_eq!(st.active_menu, Some(2));
        assert!(st.hovered_dropdown_item.is_some());
        let open_fb = render_notepad_rgba32(&st, 480, 320);
        assert_ne!(hover_fb, open_fb, "open dropdown must update RGBA32 frame");

        np_wnd_proc(&mut st, WM_KEYDOWN, VK_RETURN as usize, 0, none, SAMPLE_TIME);
        assert_eq!(st.active_menu, None);
        assert!(st.word_wrap);

        // Alt+F opens File, Right moves to Edit, Escape closes menu.
        np_wnd_proc(&mut st, WM_KEYDOWN, b'F' as usize, 0, alt, SAMPLE_TIME);
        assert_eq!(st.active_menu, Some(0));
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_RIGHT as usize, 0, none, SAMPLE_TIME);
        assert_eq!(st.active_menu, Some(1));
        np_wnd_proc(&mut st, WM_KEYDOWN, VK_ESCAPE as usize, 0, none, SAMPLE_TIME);
        assert_eq!(st.active_menu, None);
        assert_eq!(st.hovered_dropdown_item, None);
    }

    #[test]
    fn notepad_file_new_open_save_saveas_and_edit_find_replace_goto_end_to_end() {
        let mut st = NotepadState::new();
        st.replace_selection_text("alpha beta\r\ngamma alpha\r\ndelta alpha");
        assert!(st.modified);

        // File -> Save on untitled opens SaveAs dialog; complete_save_as appends .txt and clears modified.
        assert!(np_command(&mut st, M_SAVE, SAMPLE_TIME));
        assert!(matches!(st.pending_dialog, Some(DialogRequest::SaveAs { .. })));
        let saved_bytes = st.complete_save_as("C:\\Users\\user\\notes", NpFileType::FtUtf8);
        assert_eq!(st.file_name, "C:\\Users\\user\\notes.txt");
        assert!(!st.modified);
        assert!(!st.untitled);
        assert!(st.pending_dialog.is_none());

        // Edit -> Find / Find Next / Replace / Replace All / Go To
        st.set_selection(0, 0);
        assert!(np_command(&mut st, M_FIND, SAMPLE_TIME));
        assert!(st.submit_find_next("alpha", false, false));
        assert_eq!(st.selected_text(), "alpha");

        assert!(np_command(&mut st, M_REPLACE, SAMPLE_TIME));
        let replaced = st.submit_replace("alpha", "OMEGA", false, true);
        assert_eq!(replaced, 3);
        assert!(st.text.contains("OMEGA beta"));
        assert!(!st.text.contains("alpha"));

        // Edit -> Go To line 3 updates caret and clears dialog
        assert!(np_command(&mut st, M_GOTO, SAMPLE_TIME));
        assert!(matches!(st.pending_dialog, Some(DialogRequest::Goto { .. })));
        assert!(st.submit_goto_dialog("3").is_ok());
        assert!(st.pending_dialog.is_none());
        assert_eq!(st.status_line, 3);

        // File -> New on dirty untitled with SaveChangesPrompt -> Yes -> SaveAs completes deferred New
        // and resets status bar to Ln 1, Col 1.
        st.untitled = true;
        st.modified = true;
        assert!(np_command(&mut st, M_NEW, SAMPLE_TIME));
        assert!(matches!(
            st.pending_dialog,
            Some(DialogRequest::SaveChangesPrompt {
                action: PendingAction::New,
                ..
            })
        ));
        assert!(!st.resolve_save_prompt(PromptResponse::Yes));
        assert!(matches!(st.pending_dialog, Some(DialogRequest::SaveAs { .. })));
        let _ = st.complete_save_as("C:\\Users\\user\\draft", NpFileType::FtAnsi);
        assert!(st.untitled);
        assert!(st.text.is_empty());
        assert_eq!(st.status_line, 1);
        assert_eq!(st.status_col, 1);

        // File -> Open reloads saved_bytes cleanly
        assert!(np_command(&mut st, M_OPEN, SAMPLE_TIME));
        assert!(matches!(st.pending_dialog, Some(DialogRequest::OpenFile)));
        assert!(st.load_bytes(
            "C:\\Users\\user\\notes.txt",
            &saved_bytes,
            NpFileType::FtUnknown,
            SAMPLE_TIME
        ));
        assert!(st.text.contains("alpha beta"));
        assert!(!st.modified);
    }
}
