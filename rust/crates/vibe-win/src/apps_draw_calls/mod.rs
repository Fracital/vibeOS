#![forbid(unsafe_code)]

//! Exact Windows Draw-Call Emitters for all 9 inbox applications:
//! Notepad, Task Manager, Control Panel, Calculator, Paint, Registry Editor,
//! WordPad, Run Dialog, and About Windows (`winver`).
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

pub mod admin_apps;
pub mod app_draw_op;
pub mod core_apps;

pub use admin_apps::{
    RUN_DIALOG_HEIGHT, RUN_DIALOG_WIDTH, RegTreeNode, RegValueRow, RegeditDrawSpec,
    RunDialogDrawSpec, WinverDrawSpec, WordPadDrawSpec, emit_regedit_draws, emit_run_dialog_draws,
    emit_winver_draws, emit_wordpad_draws,
};
pub use app_draw_op::{
    ABS_DOWNNORMAL, ABS_LEFTNORMAL, ABS_RIGHTNORMAL, ABS_UPNORMAL, AppDrawOp, BDR_RAISEDINNER,
    BDR_RAISEDOUTER, BDR_SUNKENINNER, BDR_SUNKENOUTER, BF_BOTTOM, BF_FLAT, BF_LEFT, BF_MIDDLE,
    BF_RECT, BF_RIGHT, BF_SOFT, BF_TOP, BP_CHECKBOX, BP_GROUPBOX, BP_PUSHBUTTON, BP_RADIOBUTTON,
    CBS_CHECKEDNORMAL, CBS_UNCHECKEDNORMAL, CBXS_DISABLED, CBXS_HOT, CBXS_NORMAL, CBXS_PRESSED,
    CLS_NORMAL, CP_BACKGROUND, CP_BORDER, CP_DROPDOWNBUTTON, CP_READONLY, CS_ACTIVE, CS_INACTIVE,
    DFCS_BUTTONCHECK, DFCS_BUTTONPUSH, DFCS_BUTTONRADIO, DFCS_CAPTIONCLOSE, DFCS_CAPTIONHELP,
    DFCS_CAPTIONMAX, DFCS_CAPTIONMIN, DFCS_CAPTIONRESTORE, DFCS_CHECKED, DFCS_INACTIVE,
    DFCS_PUSHED, DFCS_SCROLLCOMBOBOX, DFCS_SCROLLDOWN, DFCS_SCROLLLEFT, DFCS_SCROLLRIGHT,
    DFCS_SCROLLSIZEGRIP, DFCS_SCROLLUP, DFC_BUTTON, DFC_CAPTION, DFC_MENU, DFC_POPUPMENU,
    DFC_SCROLL, DT_BOTTOM, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX, DT_RIGHT,
    DT_SINGLELINE, DT_TOP, DT_VCENTER, DT_WORDBREAK, DrawList, EBP_HEADERBACKGROUND,
    EBP_NORMALGROUPBACKGROUND, EBP_NORMALGROUPHEAD, EBP_SPECIALGROUPBACKGROUND,
    EBP_SPECIALGROUPHEAD, EDGE_BUMP, EDGE_ETCHED, EDGE_RAISED, EDGE_SUNKEN, EP_EDITTEXT,
    ETS_DISABLED, ETS_FOCUSED, ETS_HOT, ETS_NORMAL, ETS_READONLY, ETS_SELECTED, FS_ACTIVE,
    FS_INACTIVE, GBS_NORMAL, GLPS_CLOSED, GLPS_OPENED, HIS_HOT, HIS_NORMAL, HIS_PRESSED,
    HIS_SORTEDNORMAL, HP_HEADERITEM, HP_HEADERSORTARROW, LISS_DISABLED, LISS_HOT, LISS_NORMAL,
    LISS_SELECTED, LISS_SELECTEDNOTFOCUS, LVP_LISTITEM, MAXBS_NORMAL, MB_ACTIVE, MB_INACTIVE,
    MENU_BARBACKGROUND, MENU_BARITEM, MINBS_NORMAL, MPI_DISABLED, MPI_HOT, MPI_NORMAL,
    PBS_DEFAULTED, PBS_DISABLED, PBS_HOT, PBS_NORMAL, PBS_PRESSED, RBS_CHECKEDNORMAL,
    RBS_UNCHECKEDNORMAL, Rect, Rgba, SBP_ARROWBTN, SBP_GRIPPERHORZ, SBP_GRIPPERVERT,
    SBP_LOWERTRACKHORZ, SBP_LOWERTRACKVERT, SBP_SIZEBOX, SBP_THUMBBTNHORZ, SBP_THUMBBTNVERT,
    SBP_UPPERTRACKHORZ, SBP_UPPERTRACKVERT, SCRBS_DISABLED, SCRBS_HOT, SCRBS_NORMAL,
    SCRBS_PRESSED, SP_GRIPPER, SP_GRIPPERPANE, SP_PANE, TABP_BODY, TABP_PANE, TABP_TABITEM,
    TABP_TABITEMLEFTEDGE, TABP_TABITEMRIGHTEDGE, TIS_DISABLED, TIS_FOCUSED, TIS_HOT, TIS_NORMAL,
    TIS_SELECTED, TP_BUTTON, TP_DROPDOWNBUTTON, TP_SEPARATOR, TREIS_HOT, TREIS_NORMAL,
    TREIS_SELECTED, TS_CHECKED, TS_DISABLED, TS_HOT, TS_NORMAL, TS_PRESSED, TVP_BRANCH, TVP_GLYPH,
    TVP_TREEITEM, ThemeClass, ThemeEra, WP_CAPTION, WP_CLOSEBUTTON, WP_FRAMEBOTTOM, WP_FRAMELEFT,
    WP_FRAMERIGHT, WP_MAXBUTTON, WP_MINBUTTON, WP_RESTOREBUTTON,
};
pub use core_apps::{
    CONTROL_PANEL_CATEGORIES, CONTROL_PANEL_CLASSIC_APPLETS, CalcDrawSpec, CalcKeyTint, CalcMode,
    ControlPanelDrawSpec, ControlPanelView, NotepadDrawSpec, PAINT_PALETTE_28, PAINT_TOOLS,
    PaintDrawSpec, TASKMGR_GRAPH_BG, TASKMGR_GRAPH_CPU, TASKMGR_GRAPH_GRID, TASKMGR_GRAPH_KERNEL,
    TASKMGR_GRAPH_PF, TASKMGR_GRID_STEP_PX, TASKMGR_LED_UNLIT, TaskMgrAppRow, TaskMgrDrawSpec,
    TaskMgrProcessRow, TaskMgrTab, emit_calc_draws, emit_control_panel_draws, emit_notepad_draws,
    emit_paint_draws, emit_taskmgr_draws,
};

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::string::ToString;
    use alloc::vec;
    use alloc::vec::Vec;

    fn has_theme_bg(dl: &DrawList, class: ThemeClass, part_id: i32) -> bool {
        dl.ops.iter().any(|op| {
            matches!(
                op,
                AppDrawOp::DrawThemeBackground {
                    class: c,
                    part_id: p,
                    ..
                } if *c == class && *p == part_id
            )
        })
    }

    fn has_text(dl: &DrawList, needle: &str) -> bool {
        dl.ops.iter().any(|op| match op {
            AppDrawOp::DrawThemeText { text, .. } | AppDrawOp::ExtTextOut { text, .. } => {
                text == needle
            }
            _ => false,
        })
    }

    fn all_texts(dl: &DrawList) -> Vec<&str> {
        dl.ops
            .iter()
            .filter_map(|op| match op {
                AppDrawOp::DrawThemeText { text, .. } | AppDrawOp::ExtTextOut { text, .. } => {
                    Some(text.as_str())
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn notepad_emits_exact_chrome_menu_edit_scrollbar_status_and_caret() {
        let mut spec = NotepadDrawSpec::default();
        spec.lines = vec!["Hello from Windows".to_string(), "Line two".to_string()];
        spec.caret_line = 1;
        spec.caret_col = 4;
        spec.caret_visible = true;

        let dl = emit_notepad_draws(ThemeEra::XpLunaBlue, &spec);

        assert!(has_theme_bg(&dl, ThemeClass::Window, WP_CAPTION));
        assert!(has_theme_bg(&dl, ThemeClass::Menu, MENU_BARBACKGROUND));
        assert!(has_theme_bg(&dl, ThemeClass::Menu, MENU_BARITEM));
        for item in ["File", "Edit", "Format", "View", "Help"] {
            assert!(has_text(&dl, item), "missing notepad menu item {item}");
        }
        assert!(has_theme_bg(&dl, ThemeClass::Edit, EP_EDITTEXT));
        assert!(has_text(&dl, "Hello from Windows"));
        assert!(has_text(&dl, "Line two"));
        assert!(has_theme_bg(&dl, ThemeClass::ScrollBar, SBP_ARROWBTN));
        assert!(has_theme_bg(&dl, ThemeClass::ScrollBar, SBP_THUMBBTNVERT));
        assert!(has_theme_bg(&dl, ThemeClass::ScrollBar, SBP_LOWERTRACKVERT));
        assert!(has_theme_bg(&dl, ThemeClass::Status, SP_PANE));
        assert!(has_theme_bg(&dl, ThemeClass::Status, SP_GRIPPER));
        assert!(has_text(&dl, "Ln 2, Col 5"));

        // Caret vertical line emitted.
        assert!(dl.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::Line { x1, y1, x2, y2, .. } if x1 == x2 && y2 > y1
        )));
    }

    #[test]
    fn taskmgr_emits_tabs_processes_and_performance_graphs() {
        // Processes tab.
        let proc_spec = TaskMgrDrawSpec::default();
        let dl_proc = emit_taskmgr_draws(ThemeEra::XpLunaBlue, &proc_spec);
        for item in ["File", "Options", "View", "Help"] {
            assert!(has_text(&dl_proc, item));
        }
        for tab in ["Applications", "Processes", "Performance", "Networking"] {
            assert!(has_text(&dl_proc, tab));
        }
        assert!(has_theme_bg(&dl_proc, ThemeClass::Tab, TABP_TABITEM));
        assert!(has_theme_bg(&dl_proc, ThemeClass::Tab, TABP_PANE));
        assert!(has_theme_bg(&dl_proc, ThemeClass::Header, HP_HEADERITEM));
        assert!(has_theme_bg(&dl_proc, ThemeClass::ListView, LVP_LISTITEM));
        assert!(has_theme_bg(&dl_proc, ThemeClass::Button, BP_PUSHBUTTON));
        assert!(has_text(&dl_proc, "End Process"));
        let status_panes = dl_proc
            .ops
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    AppDrawOp::DrawThemeBackground {
                        class: ThemeClass::Status,
                        part_id: SP_PANE,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(status_panes, 3, "Task Manager must have 3 status panes");

        // Performance tab: black wells, #008040 12px grid, #00FF00/#FF0000/#FFFF00 polylines, LED meters.
        let mut perf_spec = TaskMgrDrawSpec::default();
        perf_spec.active_tab = TaskMgrTab::Performance;
        let dl_perf = emit_taskmgr_draws(ThemeEra::Win7Aero, &perf_spec);

        assert!(dl_perf.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::FillRect { color, .. } if *color == TASKMGR_GRAPH_BG
        )));
        assert!(dl_perf.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::Line { color, .. } if *color == TASKMGR_GRAPH_GRID
        )));
        assert!(dl_perf.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::Polyline { color, points, .. } if *color == TASKMGR_GRAPH_CPU && points.len() >= 2
        )));
        assert!(dl_perf.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::Polyline { color, points, .. } if *color == TASKMGR_GRAPH_KERNEL && points.len() >= 2
        )));
        assert!(dl_perf.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::Polyline { color, points, .. } if *color == TASKMGR_GRAPH_PF && points.len() >= 2
        )));
        assert!(dl_perf.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::FillRect { color, .. } if *color == TASKMGR_LED_UNLIT
        )));
    }

    #[test]
    fn control_panel_emits_category_and_classic_views() {
        let cat_spec = ControlPanelDrawSpec::default();
        let dl_cat = emit_control_panel_draws(ThemeEra::XpLunaBlue, &cat_spec);
        assert!(has_text(&dl_cat, "Pick a category"));
        assert!(has_text(&dl_cat, "See Also"));
        assert!(has_text(&dl_cat, "Switch to Classic View"));
        assert!(has_theme_bg(
            &dl_cat,
            ThemeClass::ExplorerBar,
            EBP_SPECIALGROUPHEAD
        ));
        assert!(has_theme_bg(
            &dl_cat,
            ThemeClass::ExplorerBar,
            EBP_NORMALGROUPHEAD
        ));
        for &(name, _) in &CONTROL_PANEL_CATEGORIES {
            assert!(has_text(&dl_cat, name), "missing category {name}");
        }

        let mut classic_spec = ControlPanelDrawSpec::default();
        classic_spec.view = ControlPanelView::Classic;
        let dl_classic = emit_control_panel_draws(ThemeEra::XpLunaBlue, &classic_spec);
        assert!(has_text(&dl_classic, "Switch to Category View"));
        assert!(has_theme_bg(&dl_classic, ThemeClass::ListView, LVP_LISTITEM));
        assert!(has_text(&dl_classic, "Display"));
        assert!(has_text(&dl_classic, "System"));
    }

    #[test]
    fn calc_emits_right_aligned_edit_and_nt51_red_blue_purple_buttons() {
        let std_spec = CalcDrawSpec::default();
        let dl_std = emit_calc_draws(ThemeEra::XpLunaBlue, &std_spec);
        assert!(has_theme_bg(&dl_std, ThemeClass::Edit, EP_EDITTEXT));
        assert!(dl_std.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::ExtTextOut { text, flags, .. } if text == "0." && (flags & DT_RIGHT) != 0
        )));
        let std_btns = dl_std
            .ops
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    AppDrawOp::DrawThemeBackground {
                        class: ThemeClass::Button,
                        part_id: BP_PUSHBUTTON,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(std_btns, 27, "Standard Calculator has 27 pushbuttons");

        let mut sci_spec = CalcDrawSpec::default();
        sci_spec.mode = CalcMode::Scientific;
        sci_spec.window_rect = Rect::from_xywh(100, 80, 480, 320);
        let dl_sci = emit_calc_draws(ThemeEra::XpLunaBlue, &sci_spec);
        assert!(has_theme_bg(&dl_sci, ThemeClass::Button, BP_RADIOBUTTON));
        assert!(has_theme_bg(&dl_sci, ThemeClass::Button, BP_CHECKBOX));

        let has_red = dl_sci.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::DrawThemeText { color: Some(c), .. } if *c == Rgba::RED
        ));
        let has_blue = dl_sci.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::DrawThemeText { color: Some(c), .. } if *c == Rgba::BLUE
        ));
        let has_purple = dl_sci.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::DrawThemeText { color: Some(c), .. } if *c == Rgba::PURPLE
        ));
        assert!(has_red && has_blue && has_purple);
    }

    #[test]
    fn paint_emits_16_tools_sunken_white_canvas_scrollbars_and_28_colors() {
        let spec = PaintDrawSpec::default();
        let dl = emit_paint_draws(ThemeEra::XpLunaBlue, &spec);

        let tool_btns = dl
            .ops
            .iter()
            .filter(|op| {
                matches!(
                    op,
                    AppDrawOp::DrawThemeBackground {
                        class: ThemeClass::ToolBar,
                        part_id: TP_BUTTON,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(tool_btns, 16, "Paint must emit 16 toolbar tool buttons");
        assert!(has_theme_bg(&dl, ThemeClass::ScrollBar, SBP_THUMBBTNVERT));
        assert!(has_theme_bg(&dl, ThemeClass::ScrollBar, SBP_THUMBBTNHORZ));
        assert!(has_theme_bg(&dl, ThemeClass::Status, SP_PANE));

        // Every one of the 28 palette swatch colors must be filled.
        for &swatch in &PAINT_PALETTE_28 {
            assert!(
                dl.ops.iter().any(|op| matches!(
                    op,
                    AppDrawOp::FillRect { color, .. } if *color == swatch
                )),
                "missing paint swatch {:?}",
                swatch
            );
        }
    }

    #[test]
    fn regedit_emits_5_hkey_hives_treeview_glyphs_splitter_and_listview() {
        let spec = RegeditDrawSpec::default();
        let dl = emit_regedit_draws(ThemeEra::XpLunaBlue, &spec);

        assert!(has_theme_bg(&dl, ThemeClass::TreeView, TVP_GLYPH));
        assert!(has_theme_bg(&dl, ThemeClass::TreeView, TVP_TREEITEM));
        assert!(has_theme_bg(&dl, ThemeClass::Header, HP_HEADERITEM));
        assert!(has_theme_bg(&dl, ThemeClass::ListView, LVP_LISTITEM));
        assert!(has_theme_bg(&dl, ThemeClass::Status, SP_PANE));

        for hive in [
            "HKEY_CLASSES_ROOT",
            "HKEY_CURRENT_USER",
            "HKEY_LOCAL_MACHINE",
            "HKEY_USERS",
            "HKEY_CURRENT_CONFIG",
        ] {
            assert!(has_text(&dl, hive), "missing HKEY hive {hive}");
        }
        for col in ["Name", "Type", "Data"] {
            assert!(has_text(&dl, col), "missing regedit column {col}");
        }
        assert!(dl.ops.iter().any(|op| matches!(
            op,
            AppDrawOp::Icon { icon_id, .. } if icon_id.contains("folder")
        )));
    }

    #[test]
    fn wordpad_emits_menu_toolbar_format_bar_ruler_and_white_page() {
        let mut spec = WordPadDrawSpec::default();
        spec.bold = true;
        spec.lines = vec!["Sample paragraph".to_string()];
        let dl = emit_wordpad_draws(ThemeEra::Win7Aero, &spec);

        assert!(has_theme_bg(&dl, ThemeClass::Menu, MENU_BARITEM));
        assert!(has_theme_bg(&dl, ThemeClass::ToolBar, TP_BUTTON));
        assert!(has_theme_bg(&dl, ThemeClass::ComboBox, CP_DROPDOWNBUTTON));
        assert!(has_text(&dl, "Times New Roman"));
        assert!(has_text(&dl, "10"));
        assert!(has_text(&dl, "B"));
        assert!(has_text(&dl, "I"));
        assert!(has_text(&dl, "U"));
        assert!(has_text(&dl, "1")); // Ruler inch mark
        assert!(has_text(&dl, "Sample paragraph"));
        assert!(has_theme_bg(&dl, ThemeClass::Edit, EP_EDITTEXT));
    }

    #[test]
    fn run_dialog_matches_347x165_and_controls() {
        let mut spec = RunDialogDrawSpec::default();
        spec.command_text = "cmd".to_string();
        assert_eq!(spec.width, 347);
        assert_eq!(spec.height, 165);

        let dl = emit_run_dialog_draws(ThemeEra::XpLunaBlue, &spec);
        assert!(has_text(&dl, "Run"));
        assert!(has_text(&dl, "Open:"));
        assert!(has_text(&dl, "cmd"));
        assert!(has_text(&dl, "OK"));
        assert!(has_text(&dl, "Cancel"));
        assert!(has_text(&dl, "Browse..."));
        assert!(has_theme_bg(&dl, ThemeClass::ComboBox, CP_DROPDOWNBUTTON));
        assert!(has_theme_bg(&dl, ThemeClass::Button, BP_PUSHBUTTON));
    }

    #[test]
    fn winver_emits_era_banner_microsoft_windows_text_and_ok_button() {
        for era in ThemeEra::all() {
            let spec = WinverDrawSpec::default();
            let dl = emit_winver_draws(era, &spec);

            assert!(dl.ops.iter().any(|op| matches!(
                op,
                AppDrawOp::Bitmap { bitmap_id, .. } if bitmap_id == era.winver_banner_id()
            )));
            assert!(has_text(&dl, era.winver_product_name()));
            assert!(has_text(&dl, era.winver_version_line()));
            assert!(has_text(&dl, era.winver_copyright()));
            assert!(has_text(&dl, "User"));
            assert!(has_text(&dl, "OK"));
        }
    }

    #[test]
    fn classic_era_uses_draw_edge_and_draw_frame_control_and_zero_invented_branding() {
        let all_lists = vec![
            emit_notepad_draws(ThemeEra::Classic, &NotepadDrawSpec::default()),
            emit_taskmgr_draws(ThemeEra::Classic, &TaskMgrDrawSpec::default()),
            emit_control_panel_draws(ThemeEra::Classic, &ControlPanelDrawSpec::default()),
            emit_calc_draws(ThemeEra::Classic, &CalcDrawSpec::default()),
            emit_paint_draws(ThemeEra::Classic, &PaintDrawSpec::default()),
            emit_regedit_draws(ThemeEra::Classic, &RegeditDrawSpec::default()),
            emit_wordpad_draws(ThemeEra::Classic, &WordPadDrawSpec::default()),
            emit_run_dialog_draws(ThemeEra::Classic, &RunDialogDrawSpec::default()),
            emit_winver_draws(ThemeEra::Classic, &WinverDrawSpec::default()),
        ];

        for dl in &all_lists {
            assert!(dl.ops.iter().any(|op| matches!(op, AppDrawOp::DrawEdge { .. })));
            assert!(dl
                .ops
                .iter()
                .any(|op| matches!(op, AppDrawOp::DrawFrameControl { .. })));
            for text in all_texts(dl) {
                let lower = text.to_ascii_lowercase();
                assert!(
                    !lower.contains("vibe"),
                    "invented branding found in draw text: {text}"
                );
            }
        }
    }
}
