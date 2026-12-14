//! 1:1 port of Microsoft Windows NT 5.1 `notepad.exe`.

#![forbid(unsafe_code)]

pub mod rc;
pub mod state;
pub mod wndproc;

pub use rc::*;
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
}
