//! 1:1 port of Microsoft Windows NT 5.1 `wordpad.exe`
//! (`shell/osshell/accesory/wordpad/`) and `regedit.exe`
//! (`base/fs/utils/regedit/`).

#![forbid(unsafe_code)]

pub mod regedit;
pub mod wordpad;

pub use regedit::{
    translate_regedit_accelerator, DwordBase, InlineRenameTarget, ListValueRow, RegEditFocusPane,
    RegEditLayout, RegEditMenuItem, RegEditMenuPopup, RegEditState, RegFavorite, RegFindMatch,
    RegFindQuery, RegValueData, RegValueKind, RegistryKeyNode, TreeVisibleRow, ValueEditorModal,
    COMPUTER_ROOT, DEFAULT_VALUE_DISPLAY, ID_ABOUT, ID_ADDTOFAVORITES, ID_CONNECT, ID_COPYKEYNAME,
    ID_DELETE, ID_DISCONNECT, ID_DISPLAYBINARY, ID_EXIT, ID_EXPORTREGFILE, ID_FIND, ID_FINDNEXT,
    ID_HELPTOPICS, ID_IMPORTREGFILE, ID_LOADHIVE, ID_MODIFY, ID_MODIFYBINARY, ID_NEWBINARYVALUE,
    ID_NEWDWORDVALUE, ID_NEWEXPANDSTRINGVALUE, ID_NEWKEY, ID_NEWMULTISTRINGVALUE,
    ID_NEWSTRINGVALUE, ID_PRINT, ID_REFRESH, ID_REMOVEFAVORITE, ID_RENAME, ID_SPLIT, ID_STATUSBAR,
    ID_UNLOADHIVE, REGEDIT_HAS_TOOLBAR, REGEDIT_LIST_COLUMNS, REGEDIT_MENUBAR, ROOT_HIVES,
};
pub use wordpad::{
    format_date_time, translate_wordpad_accelerator, CharFormat, DateTimeFormat,
    FormatToolbarControl, Paragraph, ParagraphAlignment, RulerState, RulerTick, RulerTickKind,
    SelectionRange, StandardToolbarAction, StandardToolbarButton, StyledRun, UiRect,
    WordPadChromeMode, WordPadFindOptions, WordPadLayout, WordPadMenuItem, WordPadMenuPopup,
    WordPadRibbonTab, WordPadRibbonTabSpec, WordPadState, DEFAULT_FONT_FAMILY, DEFAULT_FONT_PT,
    DEFAULT_RULER_INCHES, DEFAULT_TEXT_COLOR, FORMAT_TOOLBAR_CONTROLS, ID_APP_ABOUT, ID_APP_EXIT,
    ID_CHAR_BOLD, ID_CHAR_COLOR, ID_CHAR_ITALIC, ID_CHAR_UNDERLINE, ID_EDIT_CLEAR, ID_EDIT_COPY,
    ID_EDIT_CUT, ID_EDIT_FIND, ID_EDIT_PASTE, ID_EDIT_PASTE_SPECIAL, ID_EDIT_REPEAT,
    ID_EDIT_REPLACE, ID_EDIT_SELECT_ALL, ID_EDIT_UNDO, ID_FILE_NEW, ID_FILE_OPEN,
    ID_FILE_PAGE_SETUP, ID_FILE_PRINT, ID_FILE_PRINT_PREVIEW, ID_FILE_SAVE, ID_FILE_SAVE_AS,
    ID_FORMAT_BULLET, ID_FORMAT_FONT, ID_FORMAT_PARAGRAPH, ID_FORMAT_TABS, ID_HELP_FINDER,
    ID_INSERT_DATE_TIME, ID_OLE_INSERT_NEW, ID_PARA_CENTER, ID_PARA_LEFT, ID_PARA_RIGHT,
    ID_VIEW_FORMATBAR, ID_VIEW_OPTIONS, ID_VIEW_RULER, ID_VIEW_STATUS_BAR, ID_VIEW_TOOLBAR,
    STANDARD_TOOLBAR_BUTTONS, TWIPS_PER_INCH, WORDPAD_CLASSIC_MENUBAR, WORDPAD_COLOR_PALETTE,
    WORDPAD_FONT_FAMILIES, WORDPAD_FONT_SIZES, WORDPAD_RIBBON_TABS,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wordpad_classic_menus_vs_ribbon_and_toolbars() {
        let classic = WordPadState::new(WordPadChromeMode::ClassicMenuBar);
        assert_eq!(
            classic.top_bar_labels(),
            vec!["&File", "&Edit", "&View", "&Insert", "F&ormat", "&Help"]
        );
        let classic_layout = classic.compute_layout(800, 600);
        assert!(classic_layout.standard_toolbar.is_some());
        assert!(classic_layout.format_toolbar.is_some());
        assert!(classic_layout.ruler.is_some());
        assert!(classic_layout.status_bar.is_some());

        let ribbon = WordPadState::new(WordPadChromeMode::Ribbon);
        assert_eq!(ribbon.top_bar_labels(), vec!["File", "Home", "View"]);
        let ribbon_layout = ribbon.compute_layout(800, 600);
        assert!(ribbon_layout.standard_toolbar.is_none());
        assert!(ribbon_layout.format_toolbar.is_none());
        assert!(ribbon_layout.ruler.is_some());

        let toolbar_labels: Vec<&str> = STANDARD_TOOLBAR_BUTTONS.iter().map(|b| b.label).collect();
        assert_eq!(
            toolbar_labels,
            vec!["New", "Open", "Save", "Print", "Find", "Cut", "Copy", "Paste", "Undo"]
        );
        assert_eq!(FORMAT_TOOLBAR_CONTROLS.len(), 10);
        assert!(WORDPAD_FONT_FAMILIES.contains(&"Times New Roman"));
        assert!(WORDPAD_FONT_SIZES.contains(&12));
        assert_eq!(WORDPAD_COLOR_PALETTE.len(), 16);

        assert_eq!(translate_wordpad_accelerator(b'B' as u16, true, false, false), Some(ID_CHAR_BOLD));
        assert_eq!(translate_wordpad_accelerator(b'I' as u16, true, false, false), Some(ID_CHAR_ITALIC));
        assert_eq!(translate_wordpad_accelerator(b'U' as u16, true, false, false), Some(ID_CHAR_UNDERLINE));
        assert_eq!(translate_wordpad_accelerator(b'F' as u16, true, false, false), Some(ID_EDIT_FIND));
        assert_eq!(translate_wordpad_accelerator(b'H' as u16, true, false, false), Some(ID_EDIT_REPLACE));
    }

    #[test]
    fn wordpad_inch_ruler_zero_to_six_inches() {
        let mut ruler = RulerState::default();
        assert_eq!(ruler.width_inches, 6);
        assert_eq!(ruler.right_indent_twips, 6 * TWIPS_PER_INCH);

        let ticks = ruler.ticks();
        assert_eq!(ticks.len(), 49);
        let inch_numbers: Vec<u8> = ticks
            .iter()
            .filter_map(|t| match t.kind {
                RulerTickKind::InchNumber(n) => Some(n),
                _ => None,
            })
            .collect();
        assert_eq!(inch_numbers, vec![0, 1, 2, 3, 4, 5, 6]);

        ruler.add_tab_stop(1440);
        ruler.add_tab_stop(720);
        assert_eq!(ruler.tab_stops_twips, vec![720, 1440]);
    }

    #[test]
    fn wordpad_rich_text_formatting_find_replace_and_datetime() {
        let mut wp = WordPadState::new(WordPadChromeMode::ClassicMenuBar);
        wp.insert_text("Hello Windows XP\nSecond line");
        assert_eq!(wp.paragraphs.len(), 2);
        assert_eq!(wp.plain_text(), "Hello Windows XP\nSecond line");

        // Format "Windows" as Bold + Italic + Underline + Arial 14pt Red.
        wp.select(6, 13);
        wp.execute_command(ID_CHAR_BOLD);
        wp.execute_command(ID_CHAR_ITALIC);
        wp.execute_command(ID_CHAR_UNDERLINE);
        wp.set_font_family("Arial");
        wp.set_font_size(14);
        wp.set_text_color(0xFF0000);

        let p0 = &wp.paragraphs[0];
        assert_eq!(p0.runs.len(), 3);
        assert_eq!(p0.runs[0].text, "Hello ");
        assert!(!p0.runs[0].bold);
        assert_eq!(p0.runs[1].text, "Windows");
        assert!(p0.runs[1].bold && p0.runs[1].italic && p0.runs[1].underline);
        assert_eq!(p0.runs[1].font_family, "Arial");
        assert_eq!(p0.runs[1].font_pt, 14);
        assert_eq!(p0.runs[1].color, 0xFF0000);
        assert_eq!(p0.runs[2].text, " XP");

        // Center-align paragraph 0 and enable bullets on paragraph 1.
        wp.select(0, 5);
        wp.execute_command(ID_PARA_CENTER);
        assert_eq!(wp.current_alignment(), ParagraphAlignment::Center);

        wp.select(17, 23);
        wp.execute_command(ID_FORMAT_BULLET);
        assert!(wp.current_bulleted());
        assert_eq!(wp.paragraphs[1].left_indent_twips, 720);

        // Find and Replace.
        wp.select(0, 0);
        wp.find_options = WordPadFindOptions {
            query: "XP".to_string(),
            replacement: "NT 5.1".to_string(),
            match_case: true,
            whole_word: true,
        };
        let found = wp.find_next().expect("must find XP");
        assert_eq!(found, SelectionRange { start: 14, end: 16 });
        assert!(wp.replace_current());
        assert_eq!(wp.paragraphs[0].plain_text(), "Hello Windows NT 5.1");

        // Insert Date/Time at end of document.
        let end = wp.total_char_len();
        wp.select(end, end);
        wp.insert_text(" ");
        wp.insert_date_time(DateTimeFormat::LongDate, 2026, 12, 14, 15, 5, 0);
        assert!(wp.plain_text().ends_with("December 14, 2026"));

        // Undo restores state prior to Date/Time insert.
        assert!(wp.execute_command(ID_EDIT_UNDO));
        assert!(!wp.plain_text().ends_with("December 14, 2026"));
    }

    #[test]
    fn wordpad_rtf_export_and_import_roundtrip() {
        let mut src = WordPadState::new(WordPadChromeMode::ClassicMenuBar);
        src.insert_text("Title\nBullet item with bold");
        src.select(0, 5);
        src.set_alignment(ParagraphAlignment::Center);
        src.set_font_family("Georgia");
        src.set_font_size(18);
        src.set_text_color(0x000080);

        src.select(6, 27);
        src.toggle_bullets();
        src.select(23, 27);
        src.toggle_bold();
        src.toggle_underline();

        let rtf = src.export_rtf();
        assert!(rtf.starts_with("{\\rtf1\\ansi"));
        assert!(rtf.contains("\\fonttbl"));
        assert!(rtf.contains("\\colortbl"));
        assert!(rtf.contains("\\qc"));
        assert!(rtf.contains("\\pnlvlblt"));

        let mut dst = WordPadState::new(WordPadChromeMode::ClassicMenuBar);
        dst.import_rtf(&rtf).expect("RTF import must succeed");
        assert_eq!(dst.plain_text(), src.plain_text());
        assert_eq!(dst.paragraphs.len(), 2);
        assert_eq!(dst.paragraphs[0].alignment, ParagraphAlignment::Center);
        assert_eq!(dst.paragraphs[0].runs[0].font_family, "Georgia");
        assert_eq!(dst.paragraphs[0].runs[0].font_pt, 18);
        assert_eq!(dst.paragraphs[0].runs[0].color, 0x000080);

        assert!(dst.paragraphs[1].bulleted);
        let bold_run = dst.paragraphs[1].runs.last().expect("bold run");
        assert_eq!(bold_run.text, "bold");
        assert!(bold_run.bold);
        assert!(bold_run.underline);
    }

    #[test]
    fn regedit_five_menus_no_toolbar_tree_and_three_column_list() {
        assert!(!REGEDIT_HAS_TOOLBAR);
        let titles: Vec<&str> = REGEDIT_MENUBAR.iter().map(|m| m.title).collect();
        assert_eq!(titles, vec!["&File", "&Edit", "&View", "F&avorites", "&Help"]);

        let col_names: Vec<&str> = REGEDIT_LIST_COLUMNS.iter().map(|(n, _)| *n).collect();
        assert_eq!(col_names, vec!["Name", "Type", "Data"]);

        let mut reg = RegEditState::new();
        let layout = reg.compute_layout(900, 600);
        assert_eq!(layout.menu_bar.h, 20);
        assert_eq!(layout.tree_pane.y, 20);
        assert!(layout.status_bar.is_some());

        // Root + 5 hives visible initially.
        let rows = reg.visible_tree_rows();
        assert_eq!(rows.len(), 6);
        assert_eq!(rows[0].label, "Computer");
        let hive_labels: Vec<&str> = rows[1..].iter().map(|r| r.label.as_str()).collect();
        assert_eq!(hive_labels, ROOT_HIVES);

        // Select HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion.
        let cv_path = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
        assert!(reg.select_key(cv_path));
        assert_eq!(
            reg.status_bar_text(),
            "Computer\\HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"
        );

        let list = reg.visible_list_rows();
        assert_eq!(list[0].name_col, "(Default)");
        assert_eq!(list[0].type_col, "REG_SZ");
        assert_eq!(list[0].data_col, "(value not set)");

        let prod = list.iter().find(|r| r.name_col == "ProductName").expect("ProductName");
        assert_eq!(prod.type_col, "REG_SZ");
        assert_eq!(prod.data_col, "Microsoft Windows XP");

        let install = list.iter().find(|r| r.name_col == "InstallDate").expect("InstallDate");
        assert_eq!(install.type_col, "REG_DWORD");
        assert!(install.data_col.starts_with("0x48000001 ("));
    }

    #[test]
    fn regedit_modal_string_and_dword_editor_with_hex_decimal_toggle() {
        let mut reg = RegEditState::new();
        let cv_path = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
        assert!(reg.select_key(cv_path));

        // Edit String (`RegisteredOwner`).
        assert!(reg.select_value("RegisteredOwner"));
        assert!(reg.execute_command(ID_MODIFY));
        match reg.active_modal.as_mut().expect("string modal") {
            ValueEditorModal::EditString { text, .. } => {
                assert_eq!(text, "Administrator");
                *text = "vida".to_string();
            }
            other => panic!("unexpected modal: {other:?}"),
        }
        reg.commit_value_editor().expect("commit string");
        assert_eq!(
            reg.get_key(cv_path).unwrap().values.get("RegisteredOwner"),
            Some(&RegValueData::Sz("vida".to_string()))
        );

        // Edit DWORD (`InstallDate`) with Hexadecimal <-> Decimal radio conversion.
        assert!(reg.select_value("InstallDate"));
        assert!(reg.execute_command(ID_MODIFY));
        {
            let modal = reg.active_modal.as_mut().expect("dword modal");
            assert_eq!(modal.dialog_title(), "Edit DWORD (32-bit) Value");
            assert!(modal.set_dword_base(DwordBase::Decimal));
            match modal {
                ValueEditorModal::EditDword { base, text, .. } => {
                    assert_eq!(*base, DwordBase::Decimal);
                    assert_eq!(text, &format!("{}", 0x4800_0001u32));
                    *text = "255".to_string();
                }
                other => panic!("unexpected modal: {other:?}"),
            }
            assert!(modal.set_dword_base(DwordBase::Hexadecimal));
            match modal {
                ValueEditorModal::EditDword { base, text, .. } => {
                    assert_eq!(*base, DwordBase::Hexadecimal);
                    assert_eq!(text, "ff");
                }
                other => panic!("unexpected modal: {other:?}"),
            }
        }
        reg.commit_value_editor().expect("commit dword");
        let list = reg.visible_list_rows();
        let row = list.iter().find(|r| r.name_col == "InstallDate").unwrap();
        assert_eq!(row.data_col, "0x000000ff (255)");
    }

    #[test]
    fn regedit_create_rename_delete_favorites_export_and_find() {
        let mut reg = RegEditState::new();
        assert!(reg.select_key("HKEY_CURRENT_USER\\Software"));

        // New Key + F2 Rename.
        let created = reg.create_new_key().expect("create key");
        assert!(created.ends_with("\\New Key #1"));
        reg.commit_rename("vibeOS").expect("rename key");
        assert_eq!(reg.status_bar_text(), "Computer\\HKEY_CURRENT_USER\\Software\\vibeOS");

        // Add Favorite and jump back later.
        assert!(reg.add_favorite("vibeOS Key"));

        // New DWORD Value + Rename.
        let vname = reg.create_new_value(RegValueKind::Dword).expect("new dword");
        assert_eq!(vname, "New Value #1");
        reg.commit_rename("EnableAero").expect("rename value");
        assert!(reg.select_value("EnableAero"));
        assert!(reg.open_value_editor(false));
        if let Some(ValueEditorModal::EditDword { text, .. }) = reg.active_modal.as_mut() {
            *text = "1".to_string();
        }
        reg.commit_value_editor().expect("commit EnableAero");

        // Export branch as .reg file.
        let exported = reg.export_reg_text("HKEY_CURRENT_USER\\Software\\vibeOS");
        assert!(exported.starts_with("Windows Registry Editor Version 5.00"));
        assert!(exported.contains("[HKEY_CURRENT_USER\\Software\\vibeOS]"));
        assert!(exported.contains("\"EnableAero\"=dword:00000001"));

        // Search (Ctrl+F) finds EnableAero from Computer root.
        assert!(reg.select_key(COMPUTER_ROOT));
        assert_eq!(translate_regedit_accelerator(b'F' as u16, true, false, false), Some(ID_FIND));
        assert_eq!(translate_regedit_accelerator(0x74, false, false, false), Some(ID_REFRESH));
        let hit = reg
            .find_first(RegFindQuery {
                text: "EnableAero".to_string(),
                look_at_keys: true,
                look_at_values: true,
                look_at_data: true,
                match_whole_string_only: false,
            })
            .expect("must find EnableAero");
        assert_eq!(hit.key_path, "Computer\\HKEY_CURRENT_USER\\Software\\vibeOS");
        assert_eq!(hit.value_name.as_deref(), Some("EnableAero"));

        // Delete value, jump to favorite, then delete key.
        assert!(reg.execute_command(ID_DELETE));
        assert!(reg.get_key("HKEY_CURRENT_USER\\Software\\vibeOS").unwrap().values.is_empty());

        assert!(reg.select_key(COMPUTER_ROOT));
        assert!(reg.jump_to_favorite("vibeOS Key"));
        assert_eq!(reg.status_bar_text(), "Computer\\HKEY_CURRENT_USER\\Software\\vibeOS");
        assert!(reg.execute_command(ID_DELETE));
        assert!(reg.get_key("HKEY_CURRENT_USER\\Software\\vibeOS").is_none());
        assert_eq!(reg.status_bar_text(), "Computer\\HKEY_CURRENT_USER\\Software");
    }
}
