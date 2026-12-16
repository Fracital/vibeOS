//! 1:1 port of Microsoft Windows NT 5.1 `wordpad.exe`
//! (`shell/osshell/accesory/wordpad/`) and `regedit.exe`
//! (`base/fs/utils/regedit/`).

#![forbid(unsafe_code)]

pub mod regedit;
pub mod wordpad;

pub use regedit::{
    translate_regedit_accelerator, DwordBase, InlineRenameTarget, ListValueRow,
    RegEditColumnHeaderLayout, RegEditFocusPane, RegEditHitTarget, RegEditLayout,
    RegEditListCellLayout, RegEditListRowLayout, RegEditMenuItem, RegEditMenuItemLayout,
    RegEditMenuPopup, RegEditState, RegEditTreeRowLayout, RegFavorite, RegFindMatch, RegFindQuery,
    RegValueData, RegValueKind, RegistryKeyNode, TreeVisibleRow, ValueEditorModal, COMPUTER_ROOT,
    DEFAULT_VALUE_DISPLAY, ID_ABOUT, ID_ADDTOFAVORITES, ID_CONNECT, ID_COPYKEYNAME, ID_DELETE,
    ID_DISCONNECT, ID_DISPLAYBINARY, ID_EXIT, ID_EXPORTREGFILE, ID_FIND, ID_FINDNEXT,
    ID_HELPTOPICS, ID_IMPORTREGFILE, ID_LOADHIVE, ID_MODIFY, ID_MODIFYBINARY, ID_NEWBINARYVALUE,
    ID_NEWDWORDVALUE, ID_NEWEXPANDSTRINGVALUE, ID_NEWKEY, ID_NEWMULTISTRINGVALUE,
    ID_NEWSTRINGVALUE, ID_PRINT, ID_REFRESH, ID_REMOVEFAVORITE, ID_RENAME, ID_SPLIT, ID_STATUSBAR,
    ID_UNLOADHIVE, REGEDIT_CELL_PAD_X, REGEDIT_HAS_TOOLBAR, REGEDIT_LIST_COLUMNS,
    REGEDIT_LIST_ROW_HEIGHT, REGEDIT_MENUBAR, REGEDIT_TREE_INDENT_PX, REGEDIT_TREE_ROW_HEIGHT,
    ROOT_HIVES,
};
pub use wordpad::{
    aligned_text_x, centered_text_y, char_format_to_text_style, effective_glyph_height,
    font_baseline_offset, format_date_time, strip_mnemonic_ampersands,
    translate_wordpad_accelerator, CharFormat, DateTimeFormat, FormatToolbarControl, Paragraph,
    ParagraphAlignment, RulerState, RulerTick, RulerTickKind, SelectionRange,
    StandardToolbarAction, StandardToolbarButton, StyledRun, UiRect, WordPadCaretMetrics,
    WordPadChromeMode, WordPadFindOptions, WordPadFormatControlLayout, WordPadHitTarget,
    WordPadLayout, WordPadLineLayout, WordPadMenuItem, WordPadMenuItemLayout, WordPadMenuPopup,
    WordPadRibbonTab, WordPadRibbonTabLayout, WordPadRibbonTabSpec, WordPadRunLayout,
    WordPadState, WordPadToolbarButtonLayout, DEFAULT_FONT_FAMILY, DEFAULT_FONT_PT,
    DEFAULT_RULER_INCHES, DEFAULT_TEXT_COLOR, FORMAT_TOOLBAR_CONTROLS, ID_APP_ABOUT, ID_APP_EXIT,
    ID_CHAR_BOLD, ID_CHAR_COLOR, ID_CHAR_ITALIC, ID_CHAR_STRIKETHROUGH, ID_CHAR_UNDERLINE,
    ID_EDIT_CLEAR, ID_EDIT_COPY,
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
        assert_eq!(FORMAT_TOOLBAR_CONTROLS.len(), 11);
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
                assert_eq!(text, "Darcy Reed");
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

    #[test]
    fn wordpad_interactive_toolbar_bold_italic_underline_font_and_alignment() {
        let mut wp = WordPadState::new(WordPadChromeMode::ClassicMenuBar);
        wp.insert_text("Hello WordPad");
        wp.select(6, 13); // "WordPad"

        let controls = wp.format_toolbar_layouts(800, 600);
        assert_eq!(controls.len(), 11);

        // Verify every toolbar control's text is vertically centered and inside its rect.
        for ctrl in &controls {
            assert!(ctrl.text_x >= ctrl.rect.x);
            assert!(ctrl.text_x < ctrl.rect.right());
            assert!(ctrl.text_y >= ctrl.rect.y);
            assert!(ctrl.text_y < ctrl.rect.bottom());
        }

        // Click Bold, Italic, Underline, FontFamilyCombo, FontSizeCombo, AlignCenter, AlignRight.
        let click_ctrl = |wp: &mut WordPadState, kind: FormatToolbarControl| {
            let layout = wp
                .format_toolbar_layouts(800, 600)
                .into_iter()
                .find(|c| c.control == kind)
                .expect("control present");
            let cx = layout.rect.x + layout.rect.w / 2;
            let cy = layout.rect.y + layout.rect.h / 2;
            let hit = wp.handle_mouse_down(800, 600, cx, cy, false);
            assert_eq!(hit, WordPadHitTarget::FormatControl(kind));
        };

        click_ctrl(&mut wp, FormatToolbarControl::Bold);
        click_ctrl(&mut wp, FormatToolbarControl::Italic);
        click_ctrl(&mut wp, FormatToolbarControl::Underline);
        click_ctrl(&mut wp, FormatToolbarControl::FontFamilyCombo);
        click_ctrl(&mut wp, FormatToolbarControl::FontSizeCombo);
        click_ctrl(&mut wp, FormatToolbarControl::AlignCenter);

        let run = &wp.paragraphs[0].runs[1];
        assert_eq!(run.text, "WordPad");
        assert!(run.bold && run.italic && run.underline);
        assert_eq!(run.font_family, "Arial");
        assert_eq!(run.font_pt, 11);
        assert_eq!(wp.current_alignment(), ParagraphAlignment::Center);

        // Toolbar pressed states reflect the active selection formatting.
        let after = wp.format_toolbar_layouts(800, 600);
        assert!(after.iter().find(|c| c.control == FormatToolbarControl::Bold).unwrap().pressed);
        assert!(after.iter().find(|c| c.control == FormatToolbarControl::Italic).unwrap().pressed);
        assert!(after.iter().find(|c| c.control == FormatToolbarControl::Underline).unwrap().pressed);
        assert!(after.iter().find(|c| c.control == FormatToolbarControl::AlignCenter).unwrap().pressed);
        assert!(!after.iter().find(|c| c.control == FormatToolbarControl::AlignLeft).unwrap().pressed);

        // Selecting "WordPad" again syncs active_format to the selected run, not the preceding "Hello " run.
        wp.select(0, 0);
        assert!(!wp.active_format.bold);
        wp.select(6, 13);
        assert!(wp.active_format.bold);
        assert_eq!(wp.active_format.font_family, "Arial");

        // Ribbon mode also exposes interactive format controls on the Home tab and switches tabs on click.
        let mut ribbon = WordPadState::new(WordPadChromeMode::Ribbon);
        assert_eq!(ribbon.format_toolbar_layouts(800, 600).len(), 11);
        let view_tab = ribbon
            .ribbon_tab_layouts(800, 600)
            .into_iter()
            .find(|t| t.tab == WordPadRibbonTab::View)
            .unwrap();
        let hit = ribbon.handle_mouse_down(
            800,
            600,
            view_tab.rect.x + view_tab.rect.w / 2,
            view_tab.rect.y + view_tab.rect.h / 2,
            false,
        );
        assert_eq!(hit, WordPadHitTarget::RibbonTab(WordPadRibbonTab::View));
        assert_eq!(ribbon.active_ribbon_tab, WordPadRibbonTab::View);
    }

    #[test]
    fn wordpad_mixed_font_baseline_and_caret_alignment_and_render() {
        let mut wp = WordPadState::new(WordPadChromeMode::ClassicMenuBar);
        wp.insert_text("Small Big\nCentered\nRight");
        wp.select(6, 9); // "Big"
        wp.set_font_size(24);

        wp.select(10, 18); // "Centered"
        wp.set_alignment(ParagraphAlignment::Center);

        wp.select(19, 24); // "Right"
        wp.set_alignment(ParagraphAlignment::Right);

        let lines = wp.layout_document_lines(800, 600);
        assert_eq!(lines.len(), 3);

        // Mixed font runs on line 0 share the exact same baseline and stay inside line rect.
        let l0 = &lines[0];
        assert_eq!(l0.runs.len(), 2);
        assert_eq!(l0.runs[0].baseline_y, l0.baseline_y);
        assert_eq!(l0.runs[1].baseline_y, l0.baseline_y);
        assert!(l0.runs[0].y >= l0.rect.y && l0.runs[0].y + l0.runs[0].h <= l0.rect.bottom());
        assert!(l0.runs[1].y >= l0.rect.y && l0.runs[1].y + l0.runs[1].h <= l0.rect.bottom());
        // Smaller run must sit lower (larger y) than the 24pt run so baselines match.
        assert!(l0.runs[0].y > l0.runs[1].y);

        // Horizontal alignment: Left < Center < Right.
        assert!(lines[0].text_x < lines[1].text_x);
        assert!(lines[1].text_x < lines[2].text_x);

        // Caret alignment at start and end of Centered line matches run start/end exactly.
        wp.select(10, 10);
        let c_start = wp.caret_metrics(800, 600);
        assert_eq!(c_start.rect.x, lines[1].text_x);
        assert_eq!(c_start.baseline_y, lines[1].baseline_y);

        wp.select(18, 18);
        let c_end = wp.caret_metrics(800, 600);
        assert_eq!(c_end.rect.x, lines[1].text_x + lines[1].text_w);

        // Clicking near the end of the Right-aligned line places the caret at offset 24.
        let click_x = lines[2].text_x + lines[2].text_w + 2;
        let click_y = lines[2].rect.y + lines[2].rect.h / 2;
        let hit = wp.handle_mouse_down(800, 600, click_x, click_y, false);
        assert_eq!(hit, WordPadHitTarget::Editor(24));
        assert_eq!(wp.selection, SelectionRange::collapsed(24));

        // Keyboard Backspace and Left/Home navigation work end-to-end.
        assert!(wp.handle_key_down(0x08, false, false, false)); // Backspace removes 't' from "Right"
        assert_eq!(wp.paragraphs[2].plain_text(), "Righ");
        assert!(wp.handle_key_down(0x24, false, false, false)); // Home
        assert_eq!(wp.selection, SelectionRange::collapsed(19));

        // Software RGBA32 render produces non-blank output without panicking.
        let mut fb = vec![0u8; 640 * 480 * 4];
        wp.render_rgba32(&mut fb, 640, 480);
        assert!(fb.iter().any(|&b| b != 0 && b != 0xFF));
    }

    #[test]
    fn regedit_interactive_expandable_tree_value_editing_and_row_column_alignment() {
        let mut reg = RegEditState::new();
        let w = 900;
        let h = 600;

        // Initially 6 visible rows: Computer + 5 hives.
        let rows = reg.tree_row_layouts(w, h);
        assert_eq!(rows.len(), 6);
        let hklm = rows
            .iter()
            .find(|r| r.label == "HKEY_LOCAL_MACHINE")
            .expect("HKLM row");
        assert!(hklm.has_children && !hklm.expanded);

        // Click the [+] toggle box on HKEY_LOCAL_MACHINE to expand it.
        let tog = hklm.toggle_rect.expect("toggle rect");
        let hit = reg.handle_mouse_down(w, h, tog.x + 4, tog.y + 4);
        assert_eq!(
            hit,
            RegEditHitTarget::TreeToggle("Computer\\HKEY_LOCAL_MACHINE".to_string())
        );
        let expanded_rows = reg.tree_row_layouts(w, h);
        assert!(expanded_rows.len() > 6);
        assert!(expanded_rows.iter().any(|r| r.label == "SOFTWARE"));

        // Select a deep descendant, then collapse HKLM: selection must move up to HKLM.
        assert!(reg.select_key("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"));
        assert!(reg.status_bar_text().ends_with("CurrentVersion"));
        reg.collapse_path("HKEY_LOCAL_MACHINE");
        assert_eq!(reg.status_bar_text(), "Computer\\HKEY_LOCAL_MACHINE");

        // Re-select CurrentVersion and verify crisp 3-column header & row text alignment.
        assert!(reg.select_key("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"));
        let headers = reg.list_header_layouts(w, h);
        assert_eq!(headers.len(), 3);
        assert_eq!(headers[0].title, "Name");
        assert_eq!(headers[1].title, "Type");
        assert_eq!(headers[2].title, "Data");
        // All 3 header titles share the exact same vertical baseline.
        assert_eq!(headers[0].text_y, headers[1].text_y);
        assert_eq!(headers[1].text_y, headers[2].text_y);

        let list_rows = reg.list_row_layouts(w, h);
        assert!(list_rows.len() >= 5);
        for row in &list_rows {
            // All 3 cells on the row share the exact same text_y and fit vertically inside row_rect.
            assert_eq!(row.name_cell.text_y, row.type_cell.text_y);
            assert_eq!(row.type_cell.text_y, row.data_cell.text_y);
            assert!(row.name_cell.text_y >= row.row_rect.y);
            assert!(row.name_cell.text_y < row.row_rect.bottom());

            // Column boundaries align pixel-for-pixel with headers and clip strictly before next column.
            assert_eq!(row.name_cell.rect.x, headers[0].rect.x);
            assert_eq!(row.type_cell.rect.x, headers[1].rect.x);
            assert_eq!(row.data_cell.rect.x, headers[2].rect.x);
            assert!(row.name_cell.clip_right <= row.type_cell.rect.x);
            assert!(row.type_cell.clip_right <= row.data_cell.rect.x);
        }

        // Double-click "ProductName" row to open the Edit String modal, edit, and commit via Enter key.
        let prod_row = list_rows
            .iter()
            .find(|r| r.name_col == "ProductName")
            .expect("ProductName row");
        let dbl = reg.handle_double_click(
            w,
            h,
            prod_row.name_cell.text_x + 4,
            prod_row.row_rect.y + prod_row.row_rect.h / 2,
        );
        assert_eq!(dbl, RegEditHitTarget::ListRow("ProductName".to_string()));
        if let Some(ValueEditorModal::EditString { text, .. }) = reg.active_modal.as_mut() {
            *text = "vibeOS NT 5.1".to_string();
        } else {
            panic!("expected EditString modal");
        }
        assert!(reg.handle_key_down(0x0D, false, false, false)); // Enter commits
        assert!(reg.active_modal.is_none());
        let updated = reg.visible_list_rows();
        let prod_after = updated.iter().find(|r| r.name_col == "ProductName").unwrap();
        assert_eq!(prod_after.data_col, "vibeOS NT 5.1");

        // Modify Binary Data on (Default) updates default_value without creating duplicate empty key.
        assert!(reg.select_value(""));
        assert!(reg.open_value_editor(true));
        if let Some(ValueEditorModal::EditBinary { hex_text, .. }) = reg.active_modal.as_mut() {
            *hex_text = "4f 4b".to_string(); // "OK"
        }
        reg.commit_value_editor().expect("commit default binary");
        let after_def = reg.visible_list_rows();
        assert_eq!(after_def.iter().filter(|r| r.raw_name.is_empty()).count(), 1);
        assert_eq!(after_def[0].data_col, "OK");

        // Keyboard Tab + ArrowRight/ArrowLeft navigation works cleanly.
        assert!(reg.handle_key_down(0x09, false, false, false)); // Tab -> Tree
        assert_eq!(reg.focus_pane, RegEditFocusPane::Tree);

        // Software RGBA32 render succeeds with and without an active modal.
        let mut fb = vec![0u8; 800 * 500 * 4];
        reg.render_rgba32(&mut fb, 800, 500);
        assert!(fb.iter().any(|&b| b != 0 && b != 0xFF));
        assert!(reg.select_value("ProductName"));
        assert!(reg.open_value_editor(false));
        reg.render_rgba32(&mut fb, 800, 500);
    }

    #[test]
    fn regedit_all_five_hives_expand_collapse_listview_status_new_key_modify_and_find() {
        let mut reg = RegEditState::new();
        let expected_hives = [
            "HKEY_CLASSES_ROOT",
            "HKEY_CURRENT_USER",
            "HKEY_LOCAL_MACHINE",
            "HKEY_USERS",
            "HKEY_CURRENT_CONFIG",
        ];

        // 1. Verify all 5 root hives expand and collapse cleanly and expose subkeys.
        for hive in expected_hives {
            let full = format!("{COMPUTER_ROOT}\\{hive}");
            assert!(reg.expand_path(&full), "hive {hive} must expand");
            let rows = reg.visible_tree_rows();
            assert!(
                rows.iter().any(|r| r.path.starts_with(&format!("{full}\\"))),
                "expanded hive {hive} must expose child subkeys"
            );
            reg.collapse_path(&full);
            let collapsed_rows = reg.visible_tree_rows();
            assert!(
                !collapsed_rows
                    .iter()
                    .any(|r| r.path.starts_with(&format!("{full}\\"))),
                "collapsed hive {hive} must hide child subkeys"
            );
        }

        // 2. Click a real subkey and verify right-hand Name | Type | Data listview + status bar.
        let cv_path = format!("{COMPUTER_ROOT}\\HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");
        assert!(reg.select_key(&cv_path));
        assert_eq!(reg.status_bar_text(), cv_path);
        let list = reg.visible_list_rows();
        assert!(
            list.iter().any(|r| r.name_col == "ProductName" && r.type_col == "REG_SZ"),
            "CurrentVersion must populate ProductName REG_SZ in listview"
        );

        // 3. New Key + Modify Value + Find (ID_FIND + find_first/find_next).
        assert!(reg.execute_command(ID_NEWKEY));
        assert!(reg.status_bar_text().contains("New Key #1"));

        assert!(reg.select_key(&cv_path));
        assert!(reg.select_value("ProductName"));
        assert!(reg.execute_command(ID_MODIFY));
        if let Some(ValueEditorModal::EditString { text, .. }) = reg.active_modal.as_mut() {
            *text = "Windows Parity".to_string();
        } else {
            panic!("expected EditString modal");
        }
        reg.commit_value_editor().expect("commit modify");
        assert!(reg
            .visible_list_rows()
            .iter()
            .any(|r| r.name_col == "ProductName" && r.data_col == "Windows Parity"));

        assert!(reg.execute_command(ID_FIND));
        assert!(reg.find_dialog_open);
        let found = reg
            .find_first(RegFindQuery {
                text: "Windows Parity".to_string(),
                look_at_keys: true,
                look_at_values: true,
                look_at_data: true,
                match_whole_string_only: false,
            })
            .expect("find_first must locate modified value");
        assert_eq!(found.value_name.as_deref(), Some("ProductName"));
    }

    #[test]
    fn wordpad_bold_italic_underline_strikethrough_align_font_bullets_and_ruler_parity() {
        let mut wp = WordPadState::new(WordPadChromeMode::Ribbon);
        wp.insert_text("Parity Check");
        wp.select_all();

        let click_ctrl = |wp: &mut WordPadState, kind: FormatToolbarControl| {
            let ctrls = wp.format_toolbar_layouts(800, 600);
            let ctrl = ctrls
                .iter()
                .find(|c| c.control == kind)
                .unwrap_or_else(|| panic!("missing toolbar control {:?}", kind));
            let hit = wp.handle_mouse_down(
                800,
                600,
                ctrl.rect.x + ctrl.rect.w / 2,
                ctrl.rect.y + ctrl.rect.h / 2,
                false,
            );
            assert_eq!(hit, WordPadHitTarget::FormatControl(kind));
        };

        // Render baseline before Strikethrough.
        let mut fb_before = vec![0u8; 800 * 600 * 4];
        wp.render_rgba32(&mut fb_before, 800, 600);

        click_ctrl(&mut wp, FormatToolbarControl::Bold);
        click_ctrl(&mut wp, FormatToolbarControl::Italic);
        click_ctrl(&mut wp, FormatToolbarControl::Underline);
        click_ctrl(&mut wp, FormatToolbarControl::Strikethrough);
        click_ctrl(&mut wp, FormatToolbarControl::FontFamilyCombo);
        click_ctrl(&mut wp, FormatToolbarControl::FontSizeCombo);
        click_ctrl(&mut wp, FormatToolbarControl::AlignRight);
        click_ctrl(&mut wp, FormatToolbarControl::Bullets);

        assert!(wp.is_bold_active());
        assert!(wp.is_italic_active());
        assert!(wp.is_underline_active());
        assert!(wp.is_strikethrough_active());
        assert_eq!(wp.current_alignment(), ParagraphAlignment::Right);
        assert!(wp.current_bulleted());

        let lines = wp.layout_document_lines(800, 600);
        assert!(lines[0].bullet_pos.is_some());
        assert!(lines[0].runs[0].strikethrough);
        assert!(lines[0].runs[0].underline);

        // Ruler margin ticks exist across full inch / half / quarter / eighth subdivisions.
        let ticks = wp.ruler.ticks();
        assert!(ticks.len() >= 48);

        let mut fb_after = vec![0u8; 800 * 600 * 4];
        wp.render_rgba32(&mut fb_after, 800, 600);
        assert_ne!(fb_before, fb_after);
    }
}
