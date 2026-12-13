//! Exact Windows draw-call emitters for the 4 administrative and shell
//! dialog inbox applications:
//! - Registry Editor (`regedit.exe`)
//! - WordPad (`wordpad.exe`)
//! - Run Dialog (`shell32.dll` `DLG_RUN`, 347x165 at 96 DPI)
//! - About Windows (`winver.exe` / `shell32.dll` `ShellAboutW`)

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::app_draw_op::{
    BF_RECT, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER,
    DT_WORDBREAK, DrawList, EDGE_ETCHED, EDGE_RAISED, EDGE_SUNKEN, EP_EDITTEXT, ETS_FOCUSED,
    ETS_NORMAL, GLPS_CLOSED, GLPS_OPENED, HIS_NORMAL, HP_HEADERITEM, LISS_NORMAL, LISS_SELECTED,
    LVP_LISTITEM, PBS_DEFAULTED, PBS_DISABLED, PBS_NORMAL, Rect, Rgba, TP_BUTTON, TP_SEPARATOR,
    TREIS_NORMAL, TREIS_SELECTED, TS_CHECKED, TS_NORMAL, TVP_GLYPH, TVP_TREEITEM, ThemeClass,
    ThemeEra,
};

// ============================================================================
// 1. Registry Editor (`regedit.exe`)
// ============================================================================

/// A visible node in the Regedit left-pane `TreeView`.
#[derive(Debug, Clone)]
pub struct RegTreeNode {
    pub name: String,
    pub depth: u8,
    pub expanded: bool,
    pub has_children: bool,
    pub selected: bool,
    pub is_computer_root: bool,
}

/// A value entry in the Regedit right-pane `ListView`.
#[derive(Debug, Clone)]
pub struct RegValueRow {
    pub name: String,
    pub reg_type: String,
    pub data: String,
    pub selected: bool,
}

/// State snapshot for emitting Registry Editor draw calls.
#[derive(Debug, Clone)]
pub struct RegeditDrawSpec {
    pub window_rect: Rect,
    pub active: bool,
    pub splitter_x: i32,
    pub tree_nodes: Vec<RegTreeNode>,
    pub values: Vec<RegValueRow>,
    pub status_path: String,
}

impl Default for RegeditDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(40, 40, 720, 480),
            active: true,
            splitter_x: 240,
            tree_nodes: vec![
                RegTreeNode {
                    name: "My Computer".to_string(),
                    depth: 0,
                    expanded: true,
                    has_children: true,
                    selected: false,
                    is_computer_root: true,
                },
                RegTreeNode {
                    name: "HKEY_CLASSES_ROOT".to_string(),
                    depth: 1,
                    expanded: false,
                    has_children: true,
                    selected: false,
                    is_computer_root: false,
                },
                RegTreeNode {
                    name: "HKEY_CURRENT_USER".to_string(),
                    depth: 1,
                    expanded: false,
                    has_children: true,
                    selected: false,
                    is_computer_root: false,
                },
                RegTreeNode {
                    name: "HKEY_LOCAL_MACHINE".to_string(),
                    depth: 1,
                    expanded: true,
                    has_children: true,
                    selected: true,
                    is_computer_root: false,
                },
                RegTreeNode {
                    name: "HKEY_USERS".to_string(),
                    depth: 1,
                    expanded: false,
                    has_children: true,
                    selected: false,
                    is_computer_root: false,
                },
                RegTreeNode {
                    name: "HKEY_CURRENT_CONFIG".to_string(),
                    depth: 1,
                    expanded: false,
                    has_children: true,
                    selected: false,
                    is_computer_root: false,
                },
            ],
            values: vec![RegValueRow {
                name: "(Default)".to_string(),
                reg_type: "REG_SZ".to_string(),
                data: "(value not set)".to_string(),
                selected: false,
            }],
            status_path: "My Computer\\HKEY_LOCAL_MACHINE".to_string(),
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for `regedit.exe`.
pub fn emit_regedit_draws(era: ThemeEra, spec: &RegeditDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        "Registry Editor",
        "regedit.exe,0",
        spec.active,
        true,
        true,
        true,
    );

    let after_menu = dl.emit_menu_bar(
        era,
        client,
        &["File", "Edit", "View", "Favorites", "Help"],
        spec.active,
        None,
    );

    let status_h = 22;
    let body = Rect::new(
        after_menu.left,
        after_menu.top,
        after_menu.right,
        (after_menu.bottom - status_h).max(after_menu.top),
    );

    let split_w = 4;
    let split_x = (body.left + spec.splitter_x).clamp(body.left + 120, body.right - 160);
    let tree_rect = Rect::new(body.left, body.top, split_x, body.bottom);
    let split_rect = Rect::new(split_x, body.top, split_x + split_w, body.bottom);
    let list_rect = Rect::new(split_rect.right, body.top, body.right, body.bottom);

    // Left TreeView pane.
    dl.draw_edge(tree_rect, EDGE_SUNKEN, BF_RECT);
    let tree_inner = tree_rect.deflate(2, 2);
    dl.fill_rect(tree_inner, era.window_bg());

    let row_h = 18;
    for (idx, node) in spec.tree_nodes.iter().enumerate() {
        let ry = tree_inner.top + 2 + (idx as i32) * row_h;
        if ry + row_h > tree_inner.bottom {
            break;
        }
        let indent = (node.depth as i32) * 18;
        let glyph_x = tree_inner.left + 4 + indent;
        let glyph_rect = Rect::from_xywh(glyph_x, ry + 4, 9, 9);

        if node.has_children {
            let g_state = if node.expanded {
                GLPS_OPENED
            } else {
                GLPS_CLOSED
            };
            if era.is_themed() {
                dl.draw_theme_bg(ThemeClass::TreeView, TVP_GLYPH, g_state, glyph_rect);
            } else {
                dl.draw_edge(glyph_rect, EDGE_SUNKEN, BF_RECT);
                // Minus bar (always) + plus vertical bar (when closed).
                dl.line(
                    glyph_rect.left + 2,
                    glyph_rect.top + 4,
                    glyph_rect.right - 2,
                    glyph_rect.top + 4,
                    era.text_color(),
                    1,
                );
                if !node.expanded {
                    dl.line(
                        glyph_rect.left + 4,
                        glyph_rect.top + 2,
                        glyph_rect.left + 4,
                        glyph_rect.bottom - 2,
                        era.text_color(),
                        1,
                    );
                }
            }
        }

        let icon_rect = Rect::from_xywh(glyph_rect.right + 4, ry + 1, 16, 16);
        let icon_id = if node.is_computer_root {
            "regedit.exe,computer"
        } else if node.expanded {
            "regedit.exe,folder_open"
        } else {
            "regedit.exe,folder_closed"
        };
        dl.icon(icon_rect, icon_id);

        let item_rect = Rect::new(icon_rect.right + 3, ry, tree_inner.right - 2, ry + row_h);
        if era.is_themed() {
            dl.draw_theme_bg(
                ThemeClass::TreeView,
                TVP_TREEITEM,
                if node.selected {
                    TREIS_SELECTED
                } else {
                    TREIS_NORMAL
                },
                item_rect,
            );
        } else if node.selected {
            dl.fill_rect(item_rect, era.highlight_bg());
        }
        dl.ext_text_out(
            item_rect,
            &node.name,
            if node.selected {
                era.highlight_text()
            } else {
                era.text_color()
            },
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
        );
    }

    // Vertical splitter bar.
    dl.fill_rect(split_rect, era.face_bg());
    dl.draw_edge(split_rect, EDGE_RAISED, BF_RECT);

    // Right ListView pane (Name | Type | Data).
    dl.draw_edge(list_rect, EDGE_SUNKEN, BF_RECT);
    let list_inner = list_rect.deflate(2, 2);
    dl.fill_rect(list_inner, era.window_bg());

    let hdr_h = 20;
    let lw = list_inner.width();
    let c1 = (lw * 32) / 100;
    let c2 = (lw * 24) / 100;
    let cols = [
        ("Name", list_inner.left, list_inner.left + c1),
        ("Type", list_inner.left + c1, list_inner.left + c1 + c2),
        ("Data", list_inner.left + c1 + c2, list_inner.right),
    ];
    for &(name, x0, x1) in &cols {
        let hr = Rect::new(x0, list_inner.top, x1, list_inner.top + hdr_h);
        if era.is_themed() {
            dl.draw_theme_bg(ThemeClass::Header, HP_HEADERITEM, HIS_NORMAL, hr);
            dl.draw_theme_text(
                ThemeClass::Header,
                HP_HEADERITEM,
                HIS_NORMAL,
                name,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                Rect::new(hr.left + 4, hr.top, hr.right - 2, hr.bottom),
                Some(era.text_color()),
            );
        } else {
            dl.draw_edge(hr, EDGE_RAISED, BF_RECT);
            dl.ext_text_out(
                Rect::new(hr.left + 4, hr.top, hr.right - 2, hr.bottom),
                name,
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );
        }
    }

    for (idx, val) in spec.values.iter().enumerate() {
        let ry = list_inner.top + hdr_h + (idx as i32) * row_h;
        if ry + row_h > list_inner.bottom {
            break;
        }
        let rr = Rect::new(list_inner.left, ry, list_inner.right, ry + row_h);
        if era.is_themed() {
            dl.draw_theme_bg(
                ThemeClass::ListView,
                LVP_LISTITEM,
                if val.selected {
                    LISS_SELECTED
                } else {
                    LISS_NORMAL
                },
                rr,
            );
        } else if val.selected {
            dl.fill_rect(rr, era.highlight_bg());
        }
        let val_icon = if val.reg_type.contains("SZ") {
            "regedit.exe,reg_sz"
        } else {
            "regedit.exe,reg_bin"
        };
        dl.icon(Rect::from_xywh(cols[0].1 + 3, ry + 1, 16, 16), val_icon);
        let tc = if val.selected {
            era.highlight_text()
        } else {
            era.text_color()
        };
        dl.ext_text_out(
            Rect::new(cols[0].1 + 22, ry, cols[0].2 - 2, ry + row_h),
            &val.name,
            tc,
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
        );
        dl.ext_text_out(
            Rect::new(cols[1].1 + 4, ry, cols[1].2 - 2, ry + row_h),
            &val.reg_type,
            tc,
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_VCENTER | DT_SINGLELINE,
        );
        dl.ext_text_out(
            Rect::new(cols[2].1 + 4, ry, cols[2].2 - 2, ry + row_h),
            &val.data,
            tc,
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
        );
    }

    let status_rect = Rect::new(after_menu.left, body.bottom, after_menu.right, after_menu.bottom);
    dl.emit_status_bar(era, status_rect, &[(&spec.status_path, 0)], true);

    dl
}

// ============================================================================
// 2. WordPad (`wordpad.exe`)
// ============================================================================

/// State snapshot for emitting WordPad draw calls.
#[derive(Debug, Clone)]
pub struct WordPadDrawSpec {
    pub window_rect: Rect,
    pub active: bool,
    pub title: String,
    pub font_family: String,
    pub font_size_pt: i32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub align: u8, // 0 = Left, 1 = Center, 2 = Right
    pub lines: Vec<String>,
    pub caret_line: usize,
    pub caret_col: usize,
    pub caret_visible: bool,
    pub show_ruler: bool,
    pub show_status_bar: bool,
}

impl Default for WordPadDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(40, 40, 680, 500),
            active: true,
            title: "Document - WordPad".to_string(),
            font_family: "Times New Roman".to_string(),
            font_size_pt: 10,
            bold: false,
            italic: false,
            underline: false,
            align: 0,
            lines: vec![String::new()],
            caret_line: 0,
            caret_col: 0,
            caret_visible: true,
            show_ruler: true,
            show_status_bar: true,
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for `wordpad.exe`.
pub fn emit_wordpad_draws(era: ThemeEra, spec: &WordPadDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        &spec.title,
        "wordpad.exe,0",
        spec.active,
        true,
        true,
        true,
    );

    let after_menu = dl.emit_menu_bar(
        era,
        client,
        &["File", "Edit", "View", "Insert", "Format", "Help"],
        spec.active,
        None,
    );

    // Row 1: Standard Toolbar.
    let tb_h = 26;
    let tb_rect = Rect::new(
        after_menu.left,
        after_menu.top,
        after_menu.right,
        after_menu.top + tb_h,
    );
    dl.fill_rect(tb_rect, era.face_bg());
    let mut bx = tb_rect.left + 4;
    for item in [
        Some("New"),
        Some("Open"),
        Some("Save"),
        None,
        Some("Print"),
        Some("Find"),
        None,
        Some("Cut"),
        Some("Copy"),
        Some("Paste"),
        Some("Undo"),
    ] {
        match item {
            Some(name) => {
                let r = Rect::from_xywh(bx, tb_rect.top + 2, 23, 22);
                if era.is_themed() {
                    dl.draw_theme_bg(ThemeClass::ToolBar, TP_BUTTON, TS_NORMAL, r);
                } else {
                    dl.draw_edge(r, EDGE_RAISED, BF_RECT);
                }
                let icon_id = format!("wordpad.exe,tb_{}", name);
                dl.icon(r.deflate(3, 3), &icon_id);
                bx += 24;
            }
            None => {
                let sep = Rect::from_xywh(bx + 2, tb_rect.top + 3, 2, 20);
                if era.is_themed() {
                    dl.draw_theme_bg(ThemeClass::ToolBar, TP_SEPARATOR, 0, sep);
                } else {
                    dl.line(sep.left, sep.top, sep.left, sep.bottom, era.separator_color(), 1);
                }
                bx += 6;
            }
        }
    }
    dl.line(
        tb_rect.left,
        tb_rect.bottom - 1,
        tb_rect.right,
        tb_rect.bottom - 1,
        era.separator_color(),
        1,
    );

    // Row 2: Format bar (Font ComboBox, Size ComboBox, B / I / U / Color / Align buttons).
    let fmt_h = 26;
    let fmt_rect = Rect::new(
        after_menu.left,
        tb_rect.bottom,
        after_menu.right,
        tb_rect.bottom + fmt_h,
    );
    dl.fill_rect(fmt_rect, era.face_bg());
    let font_cb = Rect::from_xywh(fmt_rect.left + 4, fmt_rect.top + 3, 148, 20);
    dl.emit_combo_box(era, font_cb, &spec.font_family, true);

    let size_cb = Rect::from_xywh(font_cb.right + 4, fmt_rect.top + 3, 46, 20);
    let size_str = format!("{}", spec.font_size_pt);
    dl.emit_combo_box(era, size_cb, &size_str, true);

    let mut fx = size_cb.right + 8;
    for &(label, checked, bold, italic, underline) in &[
        ("B", spec.bold, true, false, false),
        ("I", spec.italic, false, true, false),
        ("U", spec.underline, false, false, true),
    ] {
        let r = Rect::from_xywh(fx, fmt_rect.top + 2, 22, 22);
        if era.is_themed() {
            dl.draw_theme_bg(
                ThemeClass::ToolBar,
                TP_BUTTON,
                if checked { TS_CHECKED } else { TS_NORMAL },
                r,
            );
        } else {
            dl.draw_edge(r, if checked { EDGE_SUNKEN } else { EDGE_RAISED }, BF_RECT);
        }
        dl.ext_text_out_styled(
            r,
            label,
            era.text_color(),
            None,
            era.ui_font_name(),
            era.ui_font_size(),
            bold,
            italic,
            underline,
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
        fx += 23;
    }

    // Alignment buttons after separator.
    fx += 6;
    for (idx, align_lbl) in ["L", "C", "R"].iter().enumerate() {
        let checked = spec.align as usize == idx;
        let r = Rect::from_xywh(fx, fmt_rect.top + 2, 22, 22);
        if era.is_themed() {
            dl.draw_theme_bg(
                ThemeClass::ToolBar,
                TP_BUTTON,
                if checked { TS_CHECKED } else { TS_NORMAL },
                r,
            );
        }
        dl.ext_text_out(
            r,
            align_lbl,
            era.text_color(),
            era.ui_font_name(),
            era.ui_font_size(),
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
        fx += 23;
    }
    dl.line(
        fmt_rect.left,
        fmt_rect.bottom - 1,
        fmt_rect.right,
        fmt_rect.bottom - 1,
        era.separator_color(),
        1,
    );

    // Row 3: Optional Ruler with inch ticks and numbers.
    let mut page_top = fmt_rect.bottom;
    if spec.show_ruler {
        let ruler_h = 22;
        let ruler_rect = Rect::new(after_menu.left, page_top, after_menu.right, page_top + ruler_h);
        dl.fill_rect(ruler_rect, era.face_bg());
        let scale_rect = Rect::new(
            ruler_rect.left + 8,
            ruler_rect.top + 4,
            (ruler_rect.right - 24).max(ruler_rect.left + 64),
            ruler_rect.bottom - 4,
        );
        dl.fill_rect(scale_rect, Rgba::WHITE);
        dl.draw_edge(scale_rect, EDGE_SUNKEN, BF_RECT);

        let px_per_inch = 96;
        let mut inch = 1;
        while scale_rect.left + inch * px_per_inch < scale_rect.right - 8 {
            let ix = scale_rect.left + inch * px_per_inch;
            let half_x = ix - px_per_inch / 2;
            dl.line(half_x, scale_rect.top + 4, half_x, scale_rect.bottom - 3, Rgba::BLACK, 1);
            let num = format!("{}", inch);
            dl.ext_text_out(
                Rect::from_xywh(ix - 5, scale_rect.top + 1, 12, 12),
                &num,
                Rgba::BLACK,
                era.ui_font_name(),
                7,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE,
            );
            inch += 1;
        }
        page_top = ruler_rect.bottom;
    }

    // White page well + vertical scrollbar.
    let status_h = if spec.show_status_bar { 22 } else { 0 };
    let body_bottom = (after_menu.bottom - status_h).max(page_top);
    let sb_w = 17;
    let page_rect = Rect::new(
        after_menu.left,
        page_top,
        (after_menu.right - sb_w).max(after_menu.left),
        body_bottom,
    );
    if era.is_themed() {
        dl.draw_theme_bg(
            ThemeClass::Edit,
            EP_EDITTEXT,
            if spec.active { ETS_FOCUSED } else { ETS_NORMAL },
            page_rect,
        );
    } else {
        dl.draw_edge(page_rect, EDGE_SUNKEN, BF_RECT);
    }
    let page_inner = page_rect.deflate(2, 2);
    dl.fill_rect(page_inner, Rgba::WHITE);

    let line_h = (spec.font_size_pt + 8).max(16);
    for (idx, line) in spec.lines.iter().enumerate() {
        let y = page_inner.top + 8 + (idx as i32) * line_h;
        if y >= page_inner.bottom {
            break;
        }
        dl.ext_text_out_styled(
            Rect::new(page_inner.left + 10, y, page_inner.right - 10, y + line_h),
            line,
            Rgba::BLACK,
            None,
            &spec.font_family,
            spec.font_size_pt,
            spec.bold,
            spec.italic,
            spec.underline,
            DT_LEFT | DT_SINGLELINE | DT_NOPREFIX,
        );
    }
    if spec.caret_visible {
        let cx = page_inner.left + 10 + (spec.caret_col as i32) * 7;
        let cy = page_inner.top + 8 + (spec.caret_line as i32) * line_h;
        if cx < page_inner.right && cy < page_inner.bottom {
            dl.line(cx, cy, cx, cy + line_h - 2, Rgba::BLACK, 1);
        }
    }

    dl.emit_scrollbar_vert(
        era,
        Rect::new(page_rect.right, page_top, after_menu.right, body_bottom),
        50,
        0,
    );

    if spec.show_status_bar {
        let status_rect = Rect::new(after_menu.left, body_bottom, after_menu.right, after_menu.bottom);
        dl.emit_status_bar(
            era,
            status_rect,
            &[("For Help, press F1", 0), ("CAP", 36), ("NUM", 36)],
            true,
        );
    }

    dl
}

// ============================================================================
// 3. Run Dialog (`shell32.dll` `DLG_RUN`, 347x165 at 96 DPI)
// ============================================================================

/// Exact Windows `Run` dialog width at 96 DPI (`shell32.dll` `DLG_RUN`).
pub const RUN_DIALOG_WIDTH: i32 = 347;
/// Exact Windows `Run` dialog height at 96 DPI (`shell32.dll` `DLG_RUN`).
pub const RUN_DIALOG_HEIGHT: i32 = 165;

/// State snapshot for emitting the Windows `Run` dialog draw calls.
#[derive(Debug, Clone)]
pub struct RunDialogDrawSpec {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: i32,
    pub height: i32,
    pub active: bool,
    pub command_text: String,
    pub ok_enabled: bool,
}

impl Default for RunDialogDrawSpec {
    fn default() -> Self {
        Self {
            origin_x: 16,
            origin_y: 420,
            width: RUN_DIALOG_WIDTH,
            height: RUN_DIALOG_HEIGHT,
            active: true,
            command_text: String::new(),
            ok_enabled: true,
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for the Windows `Run` dialog (`347x165`).
pub fn emit_run_dialog_draws(era: ThemeEra, spec: &RunDialogDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let win_rect = Rect::from_xywh(spec.origin_x, spec.origin_y, spec.width, spec.height);
    let client = dl.emit_window_chrome(
        era,
        win_rect,
        "Run",
        "shell32.dll,24",
        spec.active,
        false,
        false,
        true,
    );

    // 32x32 Run icon on left + standard prompt text.
    let icon_rect = Rect::from_xywh(client.left + 12, client.top + 14, 32, 32);
    dl.icon(icon_rect, "shell32.dll,24");

    let prompt_rect = Rect::new(
        icon_rect.right + 12,
        client.top + 12,
        client.right - 12,
        client.top + 52,
    );
    dl.ext_text_out(
        prompt_rect,
        "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.",
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_WORDBREAK,
    );

    // "Open:" label + ComboBox.
    let open_y = client.top + 62;
    dl.ext_text_out(
        Rect::from_xywh(client.left + 12, open_y + 2, 38, 18),
        "Open:",
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
    );
    let combo_rect = Rect::new(client.left + 56, open_y, client.right - 12, open_y + 22);
    dl.emit_combo_box(era, combo_rect, &spec.command_text, true);

    // Bottom-right push buttons: OK, Cancel, Browse...
    let btn_w = 75;
    let btn_h = 23;
    let btn_y = client.bottom - btn_h - 12;
    let browse_x = client.right - 12 - btn_w;
    let cancel_x = browse_x - 6 - btn_w;
    let ok_x = cancel_x - 6 - btn_w;

    dl.emit_push_button(
        era,
        Rect::from_xywh(ok_x, btn_y, btn_w, btn_h),
        "OK",
        if spec.ok_enabled {
            PBS_DEFAULTED
        } else {
            PBS_DISABLED
        },
        None,
    );
    dl.emit_push_button(
        era,
        Rect::from_xywh(cancel_x, btn_y, btn_w, btn_h),
        "Cancel",
        PBS_NORMAL,
        None,
    );
    dl.emit_push_button(
        era,
        Rect::from_xywh(browse_x, btn_y, btn_w, btn_h),
        "Browse...",
        PBS_NORMAL,
        None,
    );

    dl
}

// ============================================================================
// 4. About Windows (`winver.exe` / `ShellAboutW`)
// ============================================================================

/// State snapshot for emitting the `About Windows` (`winver.exe`) dialog draw calls.
#[derive(Debug, Clone)]
pub struct WinverDrawSpec {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: i32,
    pub height: i32,
    pub active: bool,
    pub product_name: Option<String>,
    pub version_line: Option<String>,
    pub copyright_line: Option<String>,
    pub licensed_user: String,
    pub licensed_org: String,
}

impl Default for WinverDrawSpec {
    fn default() -> Self {
        Self {
            origin_x: 120,
            origin_y: 100,
            width: 412,
            height: 314,
            active: true,
            product_name: None,
            version_line: None,
            copyright_line: None,
            licensed_user: "User".to_string(),
            licensed_org: String::new(),
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for `winver.exe` (`About Windows`).
pub fn emit_winver_draws(era: ThemeEra, spec: &WinverDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let win_rect = Rect::from_xywh(spec.origin_x, spec.origin_y, spec.width, spec.height);
    let client = dl.emit_window_chrome(
        era,
        win_rect,
        "About Windows",
        "shell32.dll,1",
        spec.active,
        false,
        false,
        true,
    );

    // Era-specific Windows banner bitmap across top of dialog.
    let banner_h = 72;
    let banner_rect = Rect::new(client.left, client.top, client.right, client.top + banner_h);
    dl.bitmap(banner_rect, era.winver_banner_id());

    // Etched horizontal divider below banner.
    let div_y = banner_rect.bottom + 2;
    dl.draw_edge(
        Rect::new(client.left + 8, div_y, client.right - 8, div_y + 2),
        EDGE_ETCHED,
        BF_RECT,
    );

    let product = spec
        .product_name
        .as_deref()
        .unwrap_or_else(|| era.winver_product_name());
    let version = spec
        .version_line
        .as_deref()
        .unwrap_or_else(|| era.winver_version_line());
    let copyright = spec
        .copyright_line
        .as_deref()
        .unwrap_or_else(|| era.winver_copyright());

    let text_x = client.left + 48;
    let text_r = client.right - 16;

    dl.ext_text_out_styled(
        Rect::new(text_x, div_y + 12, text_r, div_y + 30),
        product,
        era.text_color(),
        None,
        era.ui_font_name(),
        era.ui_font_size(),
        true,
        false,
        false,
        DT_LEFT | DT_SINGLELINE,
    );
    dl.ext_text_out(
        Rect::new(text_x, div_y + 32, text_r, div_y + 48),
        version,
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_SINGLELINE,
    );
    dl.ext_text_out(
        Rect::new(text_x, div_y + 52, text_r, div_y + 68),
        copyright,
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_SINGLELINE,
    );
    dl.ext_text_out(
        Rect::new(text_x, div_y + 84, text_r, div_y + 114),
        "This product is licensed under the terms of the End-User License Agreement to:",
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_WORDBREAK,
    );
    dl.ext_text_out(
        Rect::new(text_x + 12, div_y + 118, text_r, div_y + 134),
        &spec.licensed_user,
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_SINGLELINE,
    );
    if !spec.licensed_org.is_empty() {
        dl.ext_text_out(
            Rect::new(text_x + 12, div_y + 136, text_r, div_y + 152),
            &spec.licensed_org,
            era.text_color(),
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_SINGLELINE,
        );
    }

    // Bottom divider + OK button.
    let btn_w = 75;
    let btn_h = 23;
    let btn_y = client.bottom - btn_h - 12;
    dl.draw_edge(
        Rect::new(client.left + 8, btn_y - 10, client.right - 8, btn_y - 8),
        EDGE_ETCHED,
        BF_RECT,
    );
    dl.emit_push_button(
        era,
        Rect::from_xywh(client.right - 12 - btn_w, btn_y, btn_w, btn_h),
        "OK",
        PBS_DEFAULTED,
        None,
    );

    dl
}
