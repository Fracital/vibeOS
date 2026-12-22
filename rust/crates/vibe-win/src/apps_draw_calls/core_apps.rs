//! Exact Windows draw-call emitters for the 5 core inbox applications:
//! - Notepad (`notepad.exe`)
//! - Windows Task Manager (`taskmgr.exe`)
//! - Control Panel (`control.exe`)
//! - Calculator (`calc.exe`)
//! - Paint (`mspaint.exe`)

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::app_draw_op::{
    BF_RECT, BP_CHECKBOX, BP_GROUPBOX, BP_RADIOBUTTON, CBS_CHECKEDNORMAL, CBS_UNCHECKEDNORMAL,
    DFCS_BUTTONCHECK, DFCS_BUTTONRADIO, DFCS_CHECKED, DFC_BUTTON, DT_CENTER, DT_END_ELLIPSIS,
    DT_LEFT, DT_NOPREFIX, DT_RIGHT, DT_SINGLELINE, DT_VCENTER, DrawList, EBP_NORMALGROUPBACKGROUND,
    EBP_NORMALGROUPHEAD, EBP_SPECIALGROUPBACKGROUND, EBP_SPECIALGROUPHEAD, EDGE_SUNKEN,
    EP_EDITTEXT, ETS_FOCUSED, ETS_NORMAL, ETS_READONLY, GBS_NORMAL, HIS_NORMAL, HP_HEADERITEM,
    LISS_NORMAL, LISS_SELECTED, LVP_LISTITEM, PBS_DEFAULTED, PBS_NORMAL, PBS_PRESSED,
    RBS_CHECKEDNORMAL, RBS_UNCHECKEDNORMAL, Rect, Rgba, TABP_PANE, TABP_TABITEM, TIS_NORMAL,
    TIS_SELECTED, TP_BUTTON, TP_SEPARATOR, TS_CHECKED, TS_DISABLED, TS_NORMAL, ThemeClass,
    ThemeEra,
};

// ============================================================================
// 1. Notepad (`notepad.exe`)
// ============================================================================

/// State snapshot for emitting Notepad draw calls.
#[derive(Debug, Clone)]
pub struct NotepadDrawSpec {
    pub window_rect: Rect,
    pub title: String,
    pub active: bool,
    pub lines: Vec<String>,
    pub caret_line: usize,
    pub caret_col: usize,
    pub caret_visible: bool,
    pub word_wrap: bool,
    pub show_status_bar: bool,
    pub scroll_pos_pct: i32,
    pub font_name: String,
    pub font_size: i32,
}

impl Default for NotepadDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(40, 40, 640, 420),
            title: "Untitled - Notepad".to_string(),
            active: true,
            lines: vec![String::new()],
            caret_line: 0,
            caret_col: 0,
            caret_visible: true,
            word_wrap: false,
            show_status_bar: true,
            scroll_pos_pct: 0,
            font_name: "Lucida Console".to_string(),
            font_size: 10,
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for `notepad.exe`.
pub fn emit_notepad_draws(era: ThemeEra, spec: &NotepadDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        &spec.title,
        "notepad.exe,0",
        spec.active,
        true,
        true,
        true,
    );

    let after_menu = dl.emit_menu_bar(
        era,
        client,
        &["File", "Edit", "Format", "View", "Help"],
        spec.active,
        None,
    );

    let status_h = if spec.show_status_bar { 22 } else { 0 };
    let body = Rect::new(
        after_menu.left,
        after_menu.top,
        after_menu.right,
        (after_menu.bottom - status_h).max(after_menu.top),
    );

    let sb_w = 17;
    let hsb_h = if spec.word_wrap { 0 } else { 17 };

    let edit_rect = Rect::new(
        body.left,
        body.top,
        (body.right - sb_w).max(body.left),
        (body.bottom - hsb_h).max(body.top),
    );

    // Client edit control well.
    let edit_state = if spec.active { ETS_FOCUSED } else { ETS_NORMAL };
    if era.is_themed() {
        dl.draw_theme_bg(ThemeClass::Edit, EP_EDITTEXT, edit_state, edit_rect);
    } else {
        dl.draw_edge(edit_rect, EDGE_SUNKEN, BF_RECT);
    }
    let text_area = edit_rect.deflate(2, 2);
    dl.fill_rect(text_area, era.window_bg());

    // Document text lines.
    let line_h = (spec.font_size + 6).max(14);
    let char_w = 8;
    let pad_x = text_area.left + 4;
    let pad_y = text_area.top + 3;
    for (idx, line) in spec.lines.iter().enumerate() {
        let y = pad_y + (idx as i32) * line_h;
        if y >= text_area.bottom {
            break;
        }
        let row_rect = Rect::new(pad_x, y, text_area.right - 2, y + line_h);
        dl.ext_text_out(
            row_rect,
            line,
            era.text_color(),
            &spec.font_name,
            spec.font_size,
            DT_LEFT | DT_SINGLELINE | DT_NOPREFIX,
        );
    }

    // Blinking text caret.
    if spec.caret_visible {
        let cx = pad_x + (spec.caret_col as i32) * char_w;
        let cy = pad_y + (spec.caret_line as i32) * line_h;
        if cx >= text_area.left && cx < text_area.right && cy < text_area.bottom {
            dl.line(cx, cy, cx, cy + line_h - 2, era.text_color(), 1);
        }
    }

    // Vertical scrollbar.
    let vsb_rect = Rect::new(edit_rect.right, body.top, body.right, edit_rect.bottom);
    dl.emit_scrollbar_vert(era, vsb_rect, 40, spec.scroll_pos_pct);

    // Optional horizontal scrollbar when Word Wrap is disabled.
    if !spec.word_wrap {
        let hsb_rect = Rect::new(body.left, edit_rect.bottom, edit_rect.right, body.bottom);
        dl.emit_scrollbar_horz(era, hsb_rect, 60, 0);
        let corner = Rect::new(edit_rect.right, edit_rect.bottom, body.right, body.bottom);
        dl.fill_rect(corner, era.face_bg());
    }

    // Status bar with Ln/Col pane and gripper.
    if spec.show_status_bar {
        let status_rect = Rect::new(
            after_menu.left,
            body.bottom,
            after_menu.right,
            after_menu.bottom,
        );
        let ln_col = format!("Ln {}, Col {}", spec.caret_line + 1, spec.caret_col + 1);
        dl.emit_status_bar(era, status_rect, &[("", 0), (&ln_col, 130)], true);
    }

    dl
}

// ============================================================================
// 2. Windows Task Manager (`taskmgr.exe`)
// ============================================================================

/// Active tab in Windows Task Manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskMgrTab {
    Applications,
    Processes,
    Performance,
    Networking,
}

/// Application row on the Applications tab.
#[derive(Debug, Clone)]
pub struct TaskMgrAppRow {
    pub title: String,
    pub status: String,
}

/// Process row on the Processes tab.
#[derive(Debug, Clone)]
pub struct TaskMgrProcessRow {
    pub image_name: String,
    pub user_name: String,
    pub cpu_pct: u8,
    pub mem_kb: u32,
}

/// State snapshot for emitting Windows Task Manager draw calls.
#[derive(Debug, Clone)]
pub struct TaskMgrDrawSpec {
    pub window_rect: Rect,
    pub active: bool,
    pub active_tab: TaskMgrTab,
    pub tasks: Vec<TaskMgrAppRow>,
    pub processes: Vec<TaskMgrProcessRow>,
    pub selected_index: Option<usize>,
    pub show_all_users: bool,
    pub cpu_usage_pct: u8,
    pub cpu_history: Vec<u8>,
    pub kernel_history: Vec<u8>,
    pub pf_usage_mb: u32,
    pub pf_limit_mb: u32,
    pub pf_history: Vec<u8>,
    pub net_history: Vec<u8>,
    pub commit_charge_k: u32,
    pub commit_limit_k: u32,
}

impl Default for TaskMgrDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(60, 50, 420, 460),
            active: true,
            active_tab: TaskMgrTab::Processes,
            tasks: vec![
                TaskMgrAppRow {
                    title: "Untitled - Notepad".to_string(),
                    status: "Running".to_string(),
                },
                TaskMgrAppRow {
                    title: "Control Panel".to_string(),
                    status: "Running".to_string(),
                },
            ],
            processes: vec![
                TaskMgrProcessRow {
                    image_name: "System Idle Process".to_string(),
                    user_name: "SYSTEM".to_string(),
                    cpu_pct: 94,
                    mem_kb: 28,
                },
                TaskMgrProcessRow {
                    image_name: "explorer.exe".to_string(),
                    user_name: "User".to_string(),
                    cpu_pct: 2,
                    mem_kb: 18420,
                },
                TaskMgrProcessRow {
                    image_name: "taskmgr.exe".to_string(),
                    user_name: "User".to_string(),
                    cpu_pct: 4,
                    mem_kb: 4920,
                },
            ],
            selected_index: Some(1),
            show_all_users: false,
            cpu_usage_pct: 24,
            cpu_history: vec![12, 18, 22, 30, 26, 20, 24, 28, 24],
            kernel_history: vec![4, 5, 6, 8, 7, 5, 6, 7, 6],
            pf_usage_mb: 312,
            pf_limit_mb: 1536,
            pf_history: vec![20, 20, 21, 21, 22, 22, 21, 20, 20],
            net_history: vec![1, 3, 2, 5, 4, 2, 1, 2, 3],
            commit_charge_k: 319488,
            commit_limit_k: 1572864,
        }
    }
}

/// Exact Task Manager performance graph colors (NT 5.1 `perfpage.cpp`).
pub const TASKMGR_GRAPH_BG: Rgba = Rgba::rgb(0x00, 0x00, 0x00);
pub const TASKMGR_GRAPH_GRID: Rgba = Rgba::rgb(0x00, 0x80, 0x40);
pub const TASKMGR_GRAPH_CPU: Rgba = Rgba::rgb(0x00, 0xFF, 0x00);
pub const TASKMGR_GRAPH_KERNEL: Rgba = Rgba::rgb(0xFF, 0x00, 0x00);
pub const TASKMGR_GRAPH_PF: Rgba = Rgba::rgb(0xFF, 0xFF, 0x00);
pub const TASKMGR_LED_UNLIT: Rgba = Rgba::rgb(0x00, 0x40, 0x00);
pub const TASKMGR_GRID_STEP_PX: i32 = 12;

/// Emits a Task Manager black sunken graph well with 12px `#008040` grid and polylines.
fn emit_taskmgr_graph_well(
    dl: &mut DrawList,
    rect: Rect,
    series: &[(&[u8], Rgba)],
) {
    dl.draw_edge(rect, EDGE_SUNKEN, BF_RECT);
    let inner = rect.deflate(2, 2);
    dl.fill_rect(inner, TASKMGR_GRAPH_BG);

    // 12px dark green grid.
    let mut gx = inner.left + TASKMGR_GRID_STEP_PX;
    while gx < inner.right {
        dl.line(gx, inner.top, gx, inner.bottom - 1, TASKMGR_GRAPH_GRID, 1);
        gx += TASKMGR_GRID_STEP_PX;
    }
    let mut gy = inner.top + TASKMGR_GRID_STEP_PX;
    while gy < inner.bottom {
        dl.line(inner.left, gy, inner.right - 1, gy, TASKMGR_GRAPH_GRID, 1);
        gy += TASKMGR_GRID_STEP_PX;
    }

    // History polylines.
    let w = inner.width().max(1);
    let h = inner.height().max(1);
    for &(samples, color) in series {
        if samples.len() < 2 {
            continue;
        }
        let mut pts = Vec::with_capacity(samples.len());
        let denom = (samples.len() - 1) as i32;
        for (i, &val) in samples.iter().enumerate() {
            let clamped = (val as i32).clamp(0, 100);
            let px = inner.left + ((i as i32) * (w - 1)) / denom;
            let py = inner.bottom - 1 - (clamped * (h - 1)) / 100;
            pts.push((px, py));
        }
        dl.polyline(pts, color, 1);
    }
}

/// Emits a Task Manager vertical 2-column segmented LED bar meter.
fn emit_taskmgr_led_meter(
    dl: &mut DrawList,
    era: ThemeEra,
    rect: Rect,
    pct: u8,
    readout: &str,
) {
    dl.draw_edge(rect, EDGE_SUNKEN, BF_RECT);
    let inner = rect.deflate(2, 2);
    dl.fill_rect(inner, TASKMGR_GRAPH_BG);

    let text_h = 16;
    let meter_bottom = (inner.bottom - text_h).max(inner.top + 8);
    let meter_top = inner.top + 6;
    let meter_h = (meter_bottom - meter_top).max(4);
    let segments = (meter_h / 3).max(4);
    let lit_segments = ((segments * (pct.min(100) as i32)) + 50) / 100;
    let col_w = ((inner.width() - 14) / 2).max(6);
    let col1_x = inner.left + 6;
    let col2_x = col1_x + col_w + 2;

    for seg in 0..segments {
        let sy = meter_bottom - 3 - seg * 3;
        if sy < meter_top {
            break;
        }
        let color = if seg < lit_segments {
            TASKMGR_GRAPH_CPU
        } else {
            TASKMGR_LED_UNLIT
        };
        dl.fill_rect(Rect::from_xywh(col1_x, sy, col_w, 2), color);
        dl.fill_rect(Rect::from_xywh(col2_x, sy, col_w, 2), color);
    }

    let text_rect = Rect::new(inner.left, meter_bottom, inner.right, inner.bottom);
    dl.ext_text_out(
        text_rect,
        readout,
        TASKMGR_GRAPH_CPU,
        era.ui_font_name(),
        era.ui_font_size(),
        DT_CENTER | DT_VCENTER | DT_SINGLELINE,
    );
}

/// Emits exact Win32/uxtheme draw calls for `taskmgr.exe`.
/// Classifies a process image name into its execution engine tag for Task Manager:
/// `VIBE` for vibeOS/Rust host/runtime services, `WASM` for Windows OS processes and
/// WASM-compiled Windows apps, and `NT` for other native/emulated Windows executables.
pub fn process_engine_label(image_name: &str) -> &'static str {
    let lower = image_name.trim().to_ascii_lowercase();
    let base = lower.rsplit(['\\', '/']).next().unwrap_or(&lower);
    if base.contains("vibe")
        || base.contains("stomp")
        || base.contains("holywisp")
        || base.contains("vgtk")
    {
        return "VIBE";
    }
    match base {
        "explorer.exe" | "cmd.exe" | "notepad.exe" | "calc.exe" | "clock.exe"
        | "clipbrd.exe" | "reversi.exe" | "winchat.exe" | "taskmgr.exe" | "mspaint.exe"
        | "regedit.exe" | "charmap.exe" | "winver.exe" | "sndvol32.exe" | "mplay32.exe"
        | "wmplayer.exe" | "moviemk.exe" | "winmine.exe" | "freecell.exe" | "sol.exe"
        | "spider.exe" | "mshearts.exe" | "wordpad.exe" | "dxdiag.exe" | "sndrec32.exe"
        | "magnify.exe" | "osk.exe" | "dwm.exe" | "iexplore.exe" | "msedge.exe"
        | "csrss.exe" | "winlogon.exe" | "services.exe" | "lsass.exe" | "svchost.exe"
        | "smss.exe" | "spoolsv.exe" | "system" | "system idle process" => "WASM",
        _ => "NT",
    }
}

pub fn emit_taskmgr_draws(era: ThemeEra, spec: &TaskMgrDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        "Windows Task Manager",
        "taskmgr.exe,0",
        spec.active,
        true,
        true,
        true,
    );

    let after_menu = dl.emit_menu_bar(
        era,
        client,
        &["File", "Options", "View", "Help"],
        spec.active,
        None,
    );

    let status_h = 22;
    let content_area = Rect::new(
        after_menu.left + 6,
        after_menu.top + 6,
        after_menu.right - 6,
        (after_menu.bottom - status_h - 4).max(after_menu.top + 6),
    );

    // Tab strip: Applications, Processes, Performance, Networking.
    let tabs = [
        (TaskMgrTab::Applications, "Applications", 78),
        (TaskMgrTab::Processes, "Processes", 68),
        (TaskMgrTab::Performance, "Performance", 78),
        (TaskMgrTab::Networking, "Networking", 74),
    ];
    let tab_h = 22;
    let pane_rect = Rect::new(
        content_area.left,
        content_area.top + tab_h,
        content_area.right,
        content_area.bottom,
    );

    if era.is_themed() {
        dl.draw_theme_bg(ThemeClass::Tab, TABP_PANE, 0, pane_rect);
    } else {
        dl.draw_edge(pane_rect, EDGE_SUNKEN, BF_RECT);
        dl.fill_rect(pane_rect.deflate(2, 2), era.face_bg());
    }

    let mut tx = content_area.left + 2;
    for &(tab_kind, label, tw) in &tabs {
        let selected = spec.active_tab == tab_kind;
        let tab_rect = Rect::new(
            tx,
            content_area.top + if selected { 0 } else { 2 },
            tx + tw,
            content_area.top + tab_h + if selected { 1 } else { 0 },
        );
        let state = if selected { TIS_SELECTED } else { TIS_NORMAL };
        if era.is_themed() {
            dl.draw_theme_bg(ThemeClass::Tab, TABP_TABITEM, state, tab_rect);
            dl.draw_theme_text(
                ThemeClass::Tab,
                TABP_TABITEM,
                state,
                label,
                DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                tab_rect,
                Some(era.text_color()),
            );
        } else {
            dl.fill_rect(tab_rect, era.face_bg());
            dl.draw_edge(tab_rect, EDGE_SUNKEN, BF_RECT);
            dl.ext_text_out(
                tab_rect,
                label,
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_CENTER | DT_VCENTER | DT_SINGLELINE,
            );
        }
        tx += tw + 1;
    }

    let inner = pane_rect.deflate(8, 8);
    match spec.active_tab {
        TaskMgrTab::Applications => {
            let list_rect = Rect::new(inner.left, inner.top, inner.right, inner.bottom - 34);
            dl.draw_edge(list_rect, EDGE_SUNKEN, BF_RECT);
            let list_inner = list_rect.deflate(2, 2);
            dl.fill_rect(list_inner, era.window_bg());

            let hdr_h = 20;
            let col1_w = (list_inner.width() * 7) / 10;
            let cols = [
                ("Task", list_inner.left, list_inner.left + col1_w),
                ("Status", list_inner.left + col1_w, list_inner.right),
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
                    dl.draw_edge(hr, EDGE_SUNKEN, BF_RECT);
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

            let row_h = 18;
            for (i, task) in spec.tasks.iter().enumerate() {
                let ry = list_inner.top + hdr_h + (i as i32) * row_h;
                if ry + row_h > list_inner.bottom {
                    break;
                }
                let row_rect = Rect::new(list_inner.left, ry, list_inner.right, ry + row_h);
                let sel = spec.selected_index == Some(i);
                if era.is_themed() {
                    dl.draw_theme_bg(
                        ThemeClass::ListView,
                        LVP_LISTITEM,
                        if sel { LISS_SELECTED } else { LISS_NORMAL },
                        row_rect,
                    );
                } else if sel {
                    dl.fill_rect(row_rect, era.highlight_bg());
                }
                let tc = if sel {
                    era.highlight_text()
                } else {
                    era.text_color()
                };
                dl.ext_text_out(
                    Rect::new(list_inner.left + 6, ry, list_inner.left + col1_w - 4, ry + row_h),
                    &task.title,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
                );
                dl.ext_text_out(
                    Rect::new(list_inner.left + col1_w + 4, ry, list_inner.right - 4, ry + row_h),
                    &task.status,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                );
            }

            let btn_y = inner.bottom - 24;
            dl.emit_push_button(
                era,
                Rect::from_xywh(inner.right - 256, btn_y, 80, 23),
                "End Task",
                PBS_NORMAL,
                None,
            );
            dl.emit_push_button(
                era,
                Rect::from_xywh(inner.right - 170, btn_y, 80, 23),
                "Switch To",
                PBS_NORMAL,
                None,
            );
            dl.emit_push_button(
                era,
                Rect::from_xywh(inner.right - 84, btn_y, 84, 23),
                "New Task...",
                PBS_NORMAL,
                None,
            );
        }
        TaskMgrTab::Processes => {
            let list_rect = Rect::new(inner.left, inner.top, inner.right, inner.bottom - 34);
            dl.draw_edge(list_rect, EDGE_SUNKEN, BF_RECT);
            let list_inner = list_rect.deflate(2, 2);
            dl.fill_rect(list_inner, era.window_bg());

            let hdr_h = 20;
            let w = list_inner.width();
            let c1 = (w * 32) / 100;
            let c2 = (w * 20) / 100;
            let c3 = (w * 12) / 100;
            let c4 = (w * 14) / 100;
            let cols = [
                ("Image Name", list_inner.left, list_inner.left + c1),
                ("User Name", list_inner.left + c1, list_inner.left + c1 + c2),
                ("CPU", list_inner.left + c1 + c2, list_inner.left + c1 + c2 + c3),
                ("Engine", list_inner.left + c1 + c2 + c3, list_inner.left + c1 + c2 + c3 + c4),
                ("Mem Usage", list_inner.left + c1 + c2 + c3 + c4, list_inner.right),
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
                    dl.draw_edge(hr, EDGE_SUNKEN, BF_RECT);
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

            let row_h = 18;
            for (i, proc_row) in spec.processes.iter().enumerate() {
                let ry = list_inner.top + hdr_h + (i as i32) * row_h;
                if ry + row_h > list_inner.bottom {
                    break;
                }
                let row_rect = Rect::new(list_inner.left, ry, list_inner.right, ry + row_h);
                let sel = spec.selected_index == Some(i);
                if era.is_themed() {
                    dl.draw_theme_bg(
                        ThemeClass::ListView,
                        LVP_LISTITEM,
                        if sel { LISS_SELECTED } else { LISS_NORMAL },
                        row_rect,
                    );
                } else if sel {
                    dl.fill_rect(row_rect, era.highlight_bg());
                }
                let tc = if sel {
                    era.highlight_text()
                } else {
                    era.text_color()
                };
                let cpu_s = format!("{:02}", proc_row.cpu_pct);
                let engine_s = process_engine_label(&proc_row.image_name);
                let mem_s = format!("{} K", proc_row.mem_kb);
                dl.ext_text_out(
                    Rect::new(cols[0].1 + 4, ry, cols[0].2 - 2, ry + row_h),
                    &proc_row.image_name,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
                );
                dl.ext_text_out(
                    Rect::new(cols[1].1 + 4, ry, cols[1].2 - 2, ry + row_h),
                    &proc_row.user_name,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                );
                dl.ext_text_out(
                    Rect::new(cols[2].1 + 2, ry, cols[2].2 - 4, ry + row_h),
                    &cpu_s,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_RIGHT | DT_VCENTER | DT_SINGLELINE,
                );
                dl.ext_text_out(
                    Rect::new(cols[3].1 + 4, ry, cols[3].2 - 2, ry + row_h),
                    engine_s,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                );
                dl.ext_text_out(
                    Rect::new(cols[4].1 + 2, ry, cols[4].2 - 4, ry + row_h),
                    &mem_s,
                    tc,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_RIGHT | DT_VCENTER | DT_SINGLELINE,
                );
            }

            // Checkbox "Show processes from all users" + "End Process" button.
            let btn_y = inner.bottom - 24;
            let chk_box = Rect::from_xywh(inner.left, btn_y + 4, 14, 14);
            if era.is_themed() {
                dl.draw_theme_bg(
                    ThemeClass::Button,
                    BP_CHECKBOX,
                    if spec.show_all_users {
                        CBS_CHECKEDNORMAL
                    } else {
                        CBS_UNCHECKEDNORMAL
                    },
                    chk_box,
                );
            } else {
                let mut st = DFCS_BUTTONCHECK;
                if spec.show_all_users {
                    st |= DFCS_CHECKED;
                }
                dl.draw_frame_control(chk_box, DFC_BUTTON, st);
            }
            dl.ext_text_out(
                Rect::from_xywh(chk_box.right + 5, btn_y + 2, 180, 18),
                "Show processes from all users",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );
            dl.emit_push_button(
                era,
                Rect::from_xywh(inner.right - 92, btn_y, 92, 23),
                "End Process",
                PBS_NORMAL,
                None,
            );
        }
        TaskMgrTab::Performance => {
            let meter_w = 88;
            let row_h = ((inner.height() - 96) / 2).max(76);

            // Row 1: CPU Usage LED meter + CPU Usage History graph.
            let cpu_meter_box = Rect::from_xywh(inner.left, inner.top, meter_w, row_h);
            let cpu_hist_box = Rect::new(
                cpu_meter_box.right + 8,
                inner.top,
                inner.right,
                inner.top + row_h,
            );
            if era.is_themed() {
                dl.draw_theme_bg(ThemeClass::Button, BP_GROUPBOX, GBS_NORMAL, cpu_meter_box);
                dl.draw_theme_bg(ThemeClass::Button, BP_GROUPBOX, GBS_NORMAL, cpu_hist_box);
            }
            dl.ext_text_out(
                Rect::from_xywh(cpu_meter_box.left + 8, cpu_meter_box.top, 76, 14),
                "CPU Usage",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_SINGLELINE,
            );
            dl.ext_text_out(
                Rect::from_xywh(cpu_hist_box.left + 8, cpu_hist_box.top, 140, 14),
                "CPU Usage History",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_SINGLELINE,
            );
            let cpu_pct_label = format!("{}%", spec.cpu_usage_pct);
            emit_taskmgr_led_meter(
                &mut dl,
                era,
                Rect::new(
                    cpu_meter_box.left + 6,
                    cpu_meter_box.top + 16,
                    cpu_meter_box.right - 6,
                    cpu_meter_box.bottom - 6,
                ),
                spec.cpu_usage_pct,
                &cpu_pct_label,
            );
            emit_taskmgr_graph_well(
                &mut dl,
                Rect::new(
                    cpu_hist_box.left + 6,
                    cpu_hist_box.top + 16,
                    cpu_hist_box.right - 6,
                    cpu_hist_box.bottom - 6,
                ),
                &[
                    (&spec.cpu_history, TASKMGR_GRAPH_CPU),
                    (&spec.kernel_history, TASKMGR_GRAPH_KERNEL),
                ],
            );

            // Row 2: PF Usage LED meter + Page File Usage History graph.
            let row2_y = cpu_meter_box.bottom + 8;
            let pf_meter_box = Rect::from_xywh(inner.left, row2_y, meter_w, row_h);
            let pf_hist_box = Rect::new(
                pf_meter_box.right + 8,
                row2_y,
                inner.right,
                row2_y + row_h,
            );
            if era.is_themed() {
                dl.draw_theme_bg(ThemeClass::Button, BP_GROUPBOX, GBS_NORMAL, pf_meter_box);
                dl.draw_theme_bg(ThemeClass::Button, BP_GROUPBOX, GBS_NORMAL, pf_hist_box);
            }
            dl.ext_text_out(
                Rect::from_xywh(pf_meter_box.left + 8, pf_meter_box.top, 76, 14),
                "PF Usage",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_SINGLELINE,
            );
            dl.ext_text_out(
                Rect::from_xywh(pf_hist_box.left + 8, pf_hist_box.top, 160, 14),
                "Page File Usage History",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_SINGLELINE,
            );
            let pf_pct = if spec.pf_limit_mb > 0 {
                ((spec.pf_usage_mb * 100) / spec.pf_limit_mb).min(100) as u8
            } else {
                0
            };
            let pf_label = format!("{} MB", spec.pf_usage_mb);
            emit_taskmgr_led_meter(
                &mut dl,
                era,
                Rect::new(
                    pf_meter_box.left + 6,
                    pf_meter_box.top + 16,
                    pf_meter_box.right - 6,
                    pf_meter_box.bottom - 6,
                ),
                pf_pct,
                &pf_label,
            );
            emit_taskmgr_graph_well(
                &mut dl,
                Rect::new(
                    pf_hist_box.left + 6,
                    pf_hist_box.top + 16,
                    pf_hist_box.right - 6,
                    pf_hist_box.bottom - 6,
                ),
                &[(&spec.pf_history, TASKMGR_GRAPH_PF)],
            );

            // Bottom counters summary.
            let stats_y = pf_meter_box.bottom + 8;
            let stats_rect = Rect::new(inner.left, stats_y, inner.right, inner.bottom);
            dl.ext_text_out(
                Rect::from_xywh(stats_rect.left + 4, stats_rect.top, 180, 16),
                "Totals",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_SINGLELINE,
            );
            dl.ext_text_out(
                Rect::from_xywh(stats_rect.left + 190, stats_rect.top, 180, 16),
                "Physical Memory (K)",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_SINGLELINE,
            );
        }
        TaskMgrTab::Networking => {
            let graph_h = ((inner.height() * 6) / 10).max(90);
            let graph_rect = Rect::new(inner.left, inner.top, inner.right, inner.top + graph_h);
            emit_taskmgr_graph_well(
                &mut dl,
                graph_rect,
                &[(&spec.net_history, TASKMGR_GRAPH_PF)],
            );

            let list_rect = Rect::new(inner.left, graph_rect.bottom + 8, inner.right, inner.bottom);
            dl.draw_edge(list_rect, EDGE_SUNKEN, BF_RECT);
            let list_inner = list_rect.deflate(2, 2);
            dl.fill_rect(list_inner, era.window_bg());
            let hdr_h = 20;
            let cw = list_inner.width() / 4;
            for (i, title) in ["Adapter Name", "Network Utilization", "Link Speed", "State"]
                .iter()
                .enumerate()
            {
                let hr = Rect::new(
                    list_inner.left + (i as i32) * cw,
                    list_inner.top,
                    list_inner.left + ((i as i32) + 1) * cw,
                    list_inner.top + hdr_h,
                );
                if era.is_themed() {
                    dl.draw_theme_bg(ThemeClass::Header, HP_HEADERITEM, HIS_NORMAL, hr);
                    dl.draw_theme_text(
                        ThemeClass::Header,
                        HP_HEADERITEM,
                        HIS_NORMAL,
                        title,
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                        Rect::new(hr.left + 4, hr.top, hr.right - 2, hr.bottom),
                        Some(era.text_color()),
                    );
                } else {
                    dl.draw_edge(hr, EDGE_SUNKEN, BF_RECT);
                    dl.ext_text_out(
                        Rect::new(hr.left + 4, hr.top, hr.right - 2, hr.bottom),
                        title,
                        era.text_color(),
                        era.ui_font_name(),
                        era.ui_font_size(),
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                    );
                }
            }
            let row_rect = Rect::new(
                list_inner.left,
                list_inner.top + hdr_h,
                list_inner.right,
                list_inner.top + hdr_h + 18,
            );
            if era.is_themed() {
                dl.draw_theme_bg(ThemeClass::ListView, LVP_LISTITEM, LISS_NORMAL, row_rect);
            }
            dl.ext_text_out(
                Rect::new(row_rect.left + 4, row_rect.top, row_rect.right - 4, row_rect.bottom),
                "Local Area Connection   1%   100 Mbps   Operational",
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );
        }
    }

    // 3-pane Status bar.
    let status_rect = Rect::new(
        after_menu.left,
        after_menu.bottom - status_h,
        after_menu.right,
        after_menu.bottom,
    );
    let p1 = format!("Processes: {}", spec.processes.len());
    let p2 = format!("CPU Usage: {}%", spec.cpu_usage_pct);
    let p3 = format!(
        "Commit Charge: {}K / {}K",
        spec.commit_charge_k, spec.commit_limit_k
    );
    dl.emit_status_bar(era, status_rect, &[(&p1, 105), (&p2, 105), (&p3, 0)], true);

    dl
}

// ============================================================================
// 3. Control Panel (`control.exe`)
// ============================================================================

/// Control Panel layout mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlPanelView {
    Category,
    Classic,
}

/// State snapshot for emitting Control Panel draw calls.
#[derive(Debug, Clone)]
pub struct ControlPanelDrawSpec {
    pub window_rect: Rect,
    pub active: bool,
    pub view: ControlPanelView,
    pub selected_index: Option<usize>,
}

impl Default for ControlPanelDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(30, 30, 740, 520),
            active: true,
            view: ControlPanelView::Category,
            selected_index: None,
        }
    }
}

/// Authentic Windows XP Control Panel Category View entries.
pub const CONTROL_PANEL_CATEGORIES: [(&str, &str); 10] = [
    ("Appearance and Themes", "shell32.dll,21"),
    ("Network and Internet Connections", "ncpa.cpl,0"),
    ("Add or Remove Programs", "appwiz.cpl,0"),
    ("Sounds, Speech, and Audio Devices", "mmsys.cpl,0"),
    ("Performance and Maintenance", "sysdm.cpl,0"),
    ("Printers and Other Hardware", "shell32.dll,16"),
    ("User Accounts", "nusrmgr.cpl,0"),
    ("Date, Time, Language, and Regional Options", "timedate.cpl,0"),
    ("Accessibility Options", "access.cpl,0"),
    ("Security Center", "wscui.cpl,0"),
];

/// Authentic Windows Control Panel Classic View `.cpl` applets.
pub const CONTROL_PANEL_CLASSIC_APPLETS: [(&str, &str); 12] = [
    ("Accessibility Options", "access.cpl,0"),
    ("Add Hardware", "hdwwiz.cpl,0"),
    ("Add or Remove Programs", "appwiz.cpl,0"),
    ("Administrative Tools", "main.cpl,0"),
    ("Date and Time", "timedate.cpl,0"),
    ("Display", "desk.cpl,0"),
    ("Folder Options", "shell32.dll,4"),
    ("Fonts", "shell32.dll,38"),
    ("Internet Options", "inetcpl.cpl,0"),
    ("Keyboard", "main.cpl,1"),
    ("Mouse", "main.cpl,2"),
    ("System", "sysdm.cpl,0"),
];

/// Emits exact Win32/uxtheme draw calls for `control.exe` (Category View & Classic View).
pub fn emit_control_panel_draws(era: ThemeEra, spec: &ControlPanelDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        "Control Panel",
        "shell32.dll,21",
        spec.active,
        true,
        true,
        true,
    );

    let after_menu = dl.emit_menu_bar(
        era,
        client,
        &["File", "Edit", "View", "Favorites", "Tools", "Help"],
        spec.active,
        None,
    );

    // Explorer standard toolbar.
    let tb_h = 28;
    let tb_rect = Rect::new(
        after_menu.left,
        after_menu.top,
        after_menu.right,
        after_menu.top + tb_h,
    );
    dl.fill_rect(tb_rect, era.face_bg());
    let mut bx = tb_rect.left + 4;
    for &(label, enabled) in &[
        ("Back", false),
        ("Forward", false),
        ("Up", true),
        ("Search", true),
        ("Folders", true),
    ] {
        let bw = (label.len() as i32) * 7 + 16;
        let r = Rect::from_xywh(bx, tb_rect.top + 3, bw, 22);
        let st = if enabled { TS_NORMAL } else { TS_DISABLED };
        if era.is_themed() {
            dl.draw_theme_bg(ThemeClass::ToolBar, TP_BUTTON, st, r);
        }
        dl.ext_text_out(
            r,
            label,
            if enabled {
                era.text_color()
            } else {
                era.disabled_text_color()
            },
            era.ui_font_name(),
            era.ui_font_size(),
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
        bx += bw + 2;
    }
    dl.line(
        tb_rect.left,
        tb_rect.bottom - 1,
        tb_rect.right,
        tb_rect.bottom - 1,
        era.separator_color(),
        1,
    );

    // Address bar.
    let addr_h = 24;
    let addr_rect = Rect::new(
        after_menu.left,
        tb_rect.bottom,
        after_menu.right,
        tb_rect.bottom + addr_h,
    );
    dl.fill_rect(addr_rect, era.face_bg());
    dl.ext_text_out(
        Rect::from_xywh(addr_rect.left + 6, addr_rect.top + 3, 48, 18),
        "Address",
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
    );
    dl.emit_combo_box(
        era,
        Rect::new(addr_rect.left + 58, addr_rect.top + 2, addr_rect.right - 6, addr_rect.bottom - 2),
        "Control Panel",
        true,
    );

    let status_h = 20;
    let main_rect = Rect::new(
        after_menu.left,
        addr_rect.bottom,
        after_menu.right,
        (after_menu.bottom - status_h).max(addr_rect.bottom),
    );

    // Left Common Tasks pane (blue ExplorerBar in XP Luna).
    let left_w = 196;
    let left_pane = Rect::new(main_rect.left, main_rect.top, main_rect.left + left_w, main_rect.bottom);
    let right_pane = Rect::new(left_pane.right, main_rect.top, main_rect.right, main_rect.bottom);

    let (pane_top, pane_bot, link_col) = match era {
        ThemeEra::XpLunaBlue => (
            Rgba::rgb(0x7B, 0xA2, 0xE7),
            Rgba::rgb(0x63, 0x75, 0xD6),
            Rgba::rgb(0x21, 0x5D, 0xC6),
        ),
        ThemeEra::XpLunaOlive => (
            Rgba::rgb(0xB9, 0xC8, 0x99),
            Rgba::rgb(0x96, 0xA8, 0x71),
            Rgba::rgb(0x3E, 0x55, 0x1E),
        ),
        ThemeEra::XpLunaSilver => (
            Rgba::rgb(0xCF, 0xD1, 0xDC),
            Rgba::rgb(0xB4, 0xB7, 0xC9),
            Rgba::rgb(0x3F, 0x3D, 0x3D),
        ),
        ThemeEra::Win11MicaDark => (
            Rgba::rgb(0x25, 0x25, 0x25),
            Rgba::rgb(0x20, 0x20, 0x20),
            Rgba::rgb(0x60, 0xCD, 0xFF),
        ),
        _ => (
            Rgba::rgb(0xE8, 0xEF, 0xF7),
            Rgba::rgb(0xD5, 0xE2, 0xF2),
            Rgba::rgb(0x00, 0x66, 0xCC),
        ),
    };
    dl.gradient_fill(left_pane, pane_top, pane_bot, true);

    // Group 1: Control Panel task box.
    let g1_head = Rect::from_xywh(left_pane.left + 12, left_pane.top + 12, left_w - 24, 24);
    let g1_body = Rect::from_xywh(left_pane.left + 12, g1_head.bottom, left_w - 24, 44);
    if era.is_themed() {
        dl.draw_theme_bg(ThemeClass::ExplorerBar, EBP_SPECIALGROUPHEAD, 0, g1_head);
        dl.draw_theme_bg(ThemeClass::ExplorerBar, EBP_SPECIALGROUPBACKGROUND, 0, g1_body);
    } else {
        dl.fill_rect(g1_head, era.highlight_bg());
        dl.fill_rect(g1_body, era.window_bg());
    }
    dl.ext_text_out_styled(
        Rect::new(g1_head.left + 8, g1_head.top, g1_head.right - 4, g1_head.bottom),
        "Control Panel",
        Rgba::WHITE,
        None,
        era.ui_font_name(),
        era.ui_font_size(),
        true,
        false,
        false,
        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
    );
    let switch_label = match spec.view {
        ControlPanelView::Category => "Switch to Classic View",
        ControlPanelView::Classic => "Switch to Category View",
    };
    dl.ext_text_out_styled(
        Rect::new(g1_body.left + 10, g1_body.top + 8, g1_body.right - 6, g1_body.top + 26),
        switch_label,
        link_col,
        None,
        era.ui_font_name(),
        era.ui_font_size(),
        false,
        false,
        true,
        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
    );

    // Group 2: See Also task box.
    let g2_head = Rect::from_xywh(left_pane.left + 12, g1_body.bottom + 14, left_w - 24, 24);
    let g2_body = Rect::from_xywh(left_pane.left + 12, g2_head.bottom, left_w - 24, 86);
    if era.is_themed() {
        dl.draw_theme_bg(ThemeClass::ExplorerBar, EBP_NORMALGROUPHEAD, 0, g2_head);
        dl.draw_theme_bg(ThemeClass::ExplorerBar, EBP_NORMALGROUPBACKGROUND, 0, g2_body);
    } else {
        dl.fill_rect(g2_head, era.face_bg());
        dl.fill_rect(g2_body, era.window_bg());
    }
    dl.ext_text_out_styled(
        Rect::new(g2_head.left + 8, g2_head.top, g2_head.right - 4, g2_head.bottom),
        "See Also",
        link_col,
        None,
        era.ui_font_name(),
        era.ui_font_size(),
        true,
        false,
        false,
        DT_LEFT | DT_VCENTER | DT_SINGLELINE,
    );
    for (i, see_item) in ["Windows Update", "Help and Support", "Other Control Panel Options"]
        .iter()
        .enumerate()
    {
        let iy = g2_body.top + 8 + (i as i32) * 22;
        dl.ext_text_out(
            Rect::new(g2_body.left + 10, iy, g2_body.right - 6, iy + 18),
            see_item,
            link_col,
            era.ui_font_name(),
            era.ui_font_size(),
            DT_LEFT | DT_VCENTER | DT_SINGLELINE,
        );
    }

    // Right pane content.
    match spec.view {
        ControlPanelView::Category => {
            let right_bg = if era == ThemeEra::XpLunaBlue {
                Rgba::rgb(0x63, 0x75, 0xD6)
            } else {
                era.window_bg()
            };
            let heading_col = if era == ThemeEra::XpLunaBlue {
                Rgba::WHITE
            } else {
                link_col
            };
            let item_col = if era == ThemeEra::XpLunaBlue {
                Rgba::WHITE
            } else {
                era.text_color()
            };
            dl.fill_rect(right_pane, right_bg);
            dl.ext_text_out_styled(
                Rect::from_xywh(right_pane.left + 20, right_pane.top + 14, 300, 26),
                "Pick a category",
                heading_col,
                None,
                era.ui_font_name(),
                15,
                true,
                false,
                false,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );

            // 2-column category grid.
            let col_w = ((right_pane.width() - 40) / 2).max(160);
            let row_h = 54;
            for (idx, &(name, icon_id)) in CONTROL_PANEL_CATEGORIES.iter().enumerate() {
                let col = (idx % 2) as i32;
                let row = (idx / 2) as i32;
                let x = right_pane.left + 20 + col * col_w;
                let y = right_pane.top + 52 + row * row_h;
                let item_rect = Rect::from_xywh(x, y, col_w - 8, 44);
                if spec.selected_index == Some(idx) && era.is_themed() {
                    dl.draw_theme_bg(ThemeClass::ListView, LVP_LISTITEM, LISS_SELECTED, item_rect);
                }
                dl.icon(Rect::from_xywh(x + 4, y + 6, 32, 32), icon_id);
                dl.ext_text_out_styled(
                    Rect::new(x + 44, y + 4, x + col_w - 10, y + 40),
                    name,
                    item_col,
                    None,
                    era.ui_font_name(),
                    era.ui_font_size(),
                    true,
                    false,
                    false,
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
                );
            }
        }
        ControlPanelView::Classic => {
            dl.fill_rect(right_pane, era.window_bg());
            let cell_w = 110;
            let cell_h = 74;
            let cols = (right_pane.width() / cell_w).max(1);
            for (idx, &(name, icon_id)) in CONTROL_PANEL_CLASSIC_APPLETS.iter().enumerate() {
                let col = (idx as i32) % cols;
                let row = (idx as i32) / cols;
                let x = right_pane.left + 12 + col * cell_w;
                let y = right_pane.top + 12 + row * cell_h;
                let cell = Rect::from_xywh(x, y, cell_w - 6, cell_h - 6);
                let sel = spec.selected_index == Some(idx);
                if era.is_themed() {
                    dl.draw_theme_bg(
                        ThemeClass::ListView,
                        LVP_LISTITEM,
                        if sel { LISS_SELECTED } else { LISS_NORMAL },
                        cell,
                    );
                } else if sel {
                    dl.fill_rect(cell, era.highlight_bg());
                }
                dl.icon(Rect::from_xywh(x + (cell_w - 38) / 2, y + 4, 32, 32), icon_id);
                dl.ext_text_out(
                    Rect::from_xywh(x + 2, y + 40, cell_w - 10, 24),
                    name,
                    if sel {
                        era.highlight_text()
                    } else {
                        era.text_color()
                    },
                    era.ui_font_name(),
                    era.ui_font_size(),
                    DT_CENTER | DT_SINGLELINE | DT_END_ELLIPSIS,
                );
            }
        }
    }

    let status_rect = Rect::new(
        after_menu.left,
        main_rect.bottom,
        after_menu.right,
        after_menu.bottom,
    );
    let status_text = match spec.view {
        ControlPanelView::Category => "10 categories",
        ControlPanelView::Classic => "12 objects",
    };
    dl.emit_status_bar(era, status_rect, &[(status_text, 0)], true);

    dl
}

// ============================================================================
// 4. Calculator (`calc.exe`)
// ============================================================================

/// Calculator view mode (`Standard` or `Scientific`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcMode {
    Standard,
    Scientific,
}

/// NT 5.1 Calculator key text color (`scikeys.c`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcKeyTint {
    Red,
    Blue,
    Purple,
}

impl CalcKeyTint {
    pub const fn color(self) -> Rgba {
        match self {
            CalcKeyTint::Red => Rgba::RED,
            CalcKeyTint::Blue => Rgba::BLUE,
            CalcKeyTint::Purple => Rgba::PURPLE,
        }
    }
}

/// State snapshot for emitting Calculator draw calls.
#[derive(Debug, Clone)]
pub struct CalcDrawSpec {
    pub window_rect: Rect,
    pub active: bool,
    pub mode: CalcMode,
    pub display_text: String,
    pub memory_set: bool,
    pub radix_index: usize,
    pub angle_index: usize,
    pub inv_checked: bool,
    pub hyp_checked: bool,
    pub pressed_label: Option<String>,
}

impl Default for CalcDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(100, 80, 260, 252),
            active: true,
            mode: CalcMode::Standard,
            display_text: "0.".to_string(),
            memory_set: false,
            radix_index: 1, // Dec
            angle_index: 0, // Degrees
            inv_checked: false,
            hyp_checked: false,
            pressed_label: None,
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for `calc.exe` (Standard & Scientific).
pub fn emit_calc_draws(era: ThemeEra, spec: &CalcDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        "Calculator",
        "calc.exe,0",
        spec.active,
        true,
        false,
        true,
    );

    let after_menu = dl.emit_menu_bar(era, client, &["Edit", "View", "Help"], spec.active, None);

    // Right-aligned readout well (`Edit::EP_EDITTEXT`).
    let disp_rect = Rect::new(
        after_menu.left + 10,
        after_menu.top + 8,
        after_menu.right - 10,
        after_menu.top + 32,
    );
    if era.is_themed() {
        dl.draw_theme_bg(ThemeClass::Edit, EP_EDITTEXT, ETS_READONLY, disp_rect);
    } else {
        dl.draw_edge(disp_rect, EDGE_SUNKEN, BF_RECT);
    }
    dl.fill_rect(disp_rect.deflate(2, 2), era.window_bg());
    dl.ext_text_out(
        Rect::new(disp_rect.left + 4, disp_rect.top + 2, disp_rect.right - 6, disp_rect.bottom - 2),
        &spec.display_text,
        era.text_color(),
        era.ui_font_name(),
        era.ui_font_size(),
        DT_RIGHT | DT_VCENTER | DT_SINGLELINE,
    );

    let mut grid_top = disp_rect.bottom + 8;

    if spec.mode == CalcMode::Scientific {
        // Radix radio group (Hex, Dec, Oct, Bin) and Angle radio group (Degrees, Radians, Grads).
        let radio_h = 20;
        let rx0 = after_menu.left + 10;
        for (i, label) in ["Hex", "Dec", "Oct", "Bin"].iter().enumerate() {
            let x = rx0 + (i as i32) * 52;
            let rb = Rect::from_xywh(x, grid_top + 3, 13, 13);
            let checked = spec.radix_index == i;
            if era.is_themed() {
                dl.draw_theme_bg(
                    ThemeClass::Button,
                    BP_RADIOBUTTON,
                    if checked {
                        RBS_CHECKEDNORMAL
                    } else {
                        RBS_UNCHECKEDNORMAL
                    },
                    rb,
                );
            } else {
                let mut st = DFCS_BUTTONRADIO;
                if checked {
                    st |= DFCS_CHECKED;
                }
                dl.draw_frame_control(rb, DFC_BUTTON, st);
            }
            dl.ext_text_out(
                Rect::from_xywh(rb.right + 3, grid_top, 34, radio_h),
                label,
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );
        }
        let ax0 = rx0 + 220;
        for (i, label) in ["Degrees", "Radians", "Grads"].iter().enumerate() {
            let x = ax0 + (i as i32) * 64;
            let rb = Rect::from_xywh(x, grid_top + 3, 13, 13);
            let checked = spec.angle_index == i;
            if era.is_themed() {
                dl.draw_theme_bg(
                    ThemeClass::Button,
                    BP_RADIOBUTTON,
                    if checked {
                        RBS_CHECKEDNORMAL
                    } else {
                        RBS_UNCHECKEDNORMAL
                    },
                    rb,
                );
            } else {
                let mut st = DFCS_BUTTONRADIO;
                if checked {
                    st |= DFCS_CHECKED;
                }
                dl.draw_frame_control(rb, DFC_BUTTON, st);
            }
            dl.ext_text_out(
                Rect::from_xywh(rb.right + 3, grid_top, 48, radio_h),
                label,
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );
        }

        // Inv and Hyp checkboxes.
        grid_top += radio_h + 4;
        for (i, &(label, checked)) in [("Inv", spec.inv_checked), ("Hyp", spec.hyp_checked)]
            .iter()
            .enumerate()
        {
            let x = rx0 + (i as i32) * 56;
            let cb = Rect::from_xywh(x, grid_top + 3, 13, 13);
            if era.is_themed() {
                dl.draw_theme_bg(
                    ThemeClass::Button,
                    BP_CHECKBOX,
                    if checked {
                        CBS_CHECKEDNORMAL
                    } else {
                        CBS_UNCHECKEDNORMAL
                    },
                    cb,
                );
            } else {
                let mut st = DFCS_BUTTONCHECK;
                if checked {
                    st |= DFCS_CHECKED;
                }
                dl.draw_frame_control(cb, DFC_BUTTON, st);
            }
            dl.ext_text_out(
                Rect::from_xywh(cb.right + 3, grid_top, 36, 18),
                label,
                era.text_color(),
                era.ui_font_name(),
                era.ui_font_size(),
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
            );
        }
        grid_top += 24;
    }

    // Memory indicator well + Backspace / CE / C top row.
    let mem_well = Rect::from_xywh(after_menu.left + 12, grid_top, 26, 26);
    dl.draw_edge(mem_well, EDGE_SUNKEN, BF_RECT);
    if spec.memory_set {
        dl.ext_text_out(
            mem_well,
            "M",
            era.text_color(),
            era.ui_font_name(),
            era.ui_font_size(),
            DT_CENTER | DT_VCENTER | DT_SINGLELINE,
        );
    }

    let top_row_x = after_menu.right - 10 - 186;
    for (i, label) in ["Backspace", "CE", "C"].iter().enumerate() {
        let bx = top_row_x + (i as i32) * 63;
        let state = if spec.pressed_label.as_deref() == Some(*label) {
            PBS_PRESSED
        } else {
            PBS_NORMAL
        };
        dl.emit_push_button(
            era,
            Rect::from_xywh(bx, grid_top, 60, 26),
            label,
            state,
            Some(CalcKeyTint::Red.color()),
        );
    }

    let keys_top = grid_top + 32;
    let bw = 36;
    let bh = 28;
    let gap = 4;

    if spec.mode == CalcMode::Scientific {
        // Left scientific block (5 columns x 5 rows) with NT 5.1 purple/blue/red key tints.
        let sci_rows: [[(&str, CalcKeyTint); 5]; 5] = [
            [
                ("Sta", CalcKeyTint::Blue),
                ("F-E", CalcKeyTint::Purple),
                ("(", CalcKeyTint::Purple),
                (")", CalcKeyTint::Purple),
                ("MC", CalcKeyTint::Red),
            ],
            [
                ("Ave", CalcKeyTint::Blue),
                ("dms", CalcKeyTint::Purple),
                ("Exp", CalcKeyTint::Purple),
                ("ln", CalcKeyTint::Purple),
                ("MR", CalcKeyTint::Red),
            ],
            [
                ("Sum", CalcKeyTint::Blue),
                ("sin", CalcKeyTint::Purple),
                ("x^y", CalcKeyTint::Purple),
                ("log", CalcKeyTint::Purple),
                ("MS", CalcKeyTint::Red),
            ],
            [
                ("s", CalcKeyTint::Blue),
                ("cos", CalcKeyTint::Purple),
                ("x^3", CalcKeyTint::Purple),
                ("n!", CalcKeyTint::Purple),
                ("M+", CalcKeyTint::Red),
            ],
            [
                ("Dat", CalcKeyTint::Blue),
                ("tan", CalcKeyTint::Purple),
                ("x^2", CalcKeyTint::Purple),
                ("1/x", CalcKeyTint::Purple),
                ("pi", CalcKeyTint::Blue),
            ],
        ];
        for (r, row) in sci_rows.iter().enumerate() {
            for (c, &(label, tint)) in row.iter().enumerate() {
                let x = after_menu.left + 10 + (c as i32) * (bw + gap);
                let y = keys_top + (r as i32) * (bh + gap);
                let st = if spec.pressed_label.as_deref() == Some(label) {
                    PBS_PRESSED
                } else {
                    PBS_NORMAL
                };
                dl.emit_push_button(
                    era,
                    Rect::from_xywh(x, y, bw, bh),
                    label,
                    st,
                    Some(tint.color()),
                );
            }
        }
    } else {
        // Standard mode: left memory column (MC, MR, MS, M+).
        for (r, label) in ["MC", "MR", "MS", "M+"].iter().enumerate() {
            let x = after_menu.left + 10;
            let y = keys_top + (r as i32) * (bh + gap);
            let st = if spec.pressed_label.as_deref() == Some(*label) {
                PBS_PRESSED
            } else {
                PBS_NORMAL
            };
            dl.emit_push_button(
                era,
                Rect::from_xywh(x, y, bw, bh),
                label,
                st,
                Some(CalcKeyTint::Red.color()),
            );
        }
    }

    // Main 5x4 keypad (digits in blue, operators in red, functions in blue/red).
    let keypad_x = if spec.mode == CalcMode::Scientific {
        after_menu.left + 10 + 5 * (bw + gap) + 8
    } else {
        after_menu.left + 10 + bw + 10
    };
    let std_rows: [[(&str, CalcKeyTint); 5]; 4] = [
        [
            ("7", CalcKeyTint::Blue),
            ("8", CalcKeyTint::Blue),
            ("9", CalcKeyTint::Blue),
            ("/", CalcKeyTint::Red),
            ("sqrt", CalcKeyTint::Blue),
        ],
        [
            ("4", CalcKeyTint::Blue),
            ("5", CalcKeyTint::Blue),
            ("6", CalcKeyTint::Blue),
            ("*", CalcKeyTint::Red),
            ("%", CalcKeyTint::Blue),
        ],
        [
            ("1", CalcKeyTint::Blue),
            ("2", CalcKeyTint::Blue),
            ("3", CalcKeyTint::Blue),
            ("-", CalcKeyTint::Red),
            ("1/x", CalcKeyTint::Blue),
        ],
        [
            ("0", CalcKeyTint::Blue),
            ("+/-", CalcKeyTint::Blue),
            (".", CalcKeyTint::Blue),
            ("+", CalcKeyTint::Red),
            ("=", CalcKeyTint::Red),
        ],
    ];
    for (r, row) in std_rows.iter().enumerate() {
        for (c, &(label, tint)) in row.iter().enumerate() {
            let x = keypad_x + (c as i32) * (bw + gap);
            let y = keys_top + (r as i32) * (bh + gap);
            let st = if spec.pressed_label.as_deref() == Some(label) {
                PBS_PRESSED
            } else if label == "=" {
                PBS_DEFAULTED
            } else {
                PBS_NORMAL
            };
            dl.emit_push_button(
                era,
                Rect::from_xywh(x, y, bw, bh),
                label,
                st,
                Some(tint.color()),
            );
        }
    }

    dl
}

// ============================================================================
// 5. Paint (`mspaint.exe`)
// ============================================================================

/// Exact 16 classic Windows Paint tools in 2-column order.
pub const PAINT_TOOLS: [&str; 16] = [
    "Free-Form Select",
    "Select",
    "Eraser/Color Eraser",
    "Fill With Color",
    "Pick Color",
    "Magnifier",
    "Pencil",
    "Brush",
    "Airbrush",
    "Text",
    "Line",
    "Curve",
    "Rectangle",
    "Polygon",
    "Ellipse",
    "Rounded Rectangle",
];

/// Exact 28 classic Windows Paint ColorBox palette swatches (2 rows x 14 columns).
pub const PAINT_PALETTE_28: [Rgba; 28] = [
    // Top row (14 colors)
    Rgba::rgb(0x00, 0x00, 0x00),
    Rgba::rgb(0x80, 0x80, 0x80),
    Rgba::rgb(0x80, 0x00, 0x00),
    Rgba::rgb(0x80, 0x80, 0x00),
    Rgba::rgb(0x00, 0x80, 0x00),
    Rgba::rgb(0x00, 0x80, 0x80),
    Rgba::rgb(0x00, 0x00, 0x80),
    Rgba::rgb(0x80, 0x00, 0x80),
    Rgba::rgb(0x80, 0x80, 0x40),
    Rgba::rgb(0x00, 0x40, 0x40),
    Rgba::rgb(0x00, 0x80, 0xFF),
    Rgba::rgb(0x00, 0x40, 0x80),
    Rgba::rgb(0x80, 0x00, 0xFF),
    Rgba::rgb(0x80, 0x40, 0x00),
    // Bottom row (14 colors)
    Rgba::rgb(0xFF, 0xFF, 0xFF),
    Rgba::rgb(0xC0, 0xC0, 0xC0),
    Rgba::rgb(0xFF, 0x00, 0x00),
    Rgba::rgb(0xFF, 0xFF, 0x00),
    Rgba::rgb(0x00, 0xFF, 0x00),
    Rgba::rgb(0x00, 0xFF, 0xFF),
    Rgba::rgb(0x00, 0x00, 0xFF),
    Rgba::rgb(0xFF, 0x00, 0xFF),
    Rgba::rgb(0xFF, 0xFF, 0x80),
    Rgba::rgb(0x00, 0xFF, 0x80),
    Rgba::rgb(0x80, 0xFF, 0xFF),
    Rgba::rgb(0x80, 0x80, 0xFF),
    Rgba::rgb(0xFF, 0x00, 0x80),
    Rgba::rgb(0xFF, 0x80, 0x40),
];

/// State snapshot for emitting Paint draw calls.
#[derive(Debug, Clone)]
pub struct PaintDrawSpec {
    pub window_rect: Rect,
    pub active: bool,
    pub title: String,
    pub selected_tool: usize,
    pub fg_color: Rgba,
    pub bg_color: Rgba,
    pub canvas_w: i32,
    pub canvas_h: i32,
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub status_help: String,
}

impl Default for PaintDrawSpec {
    fn default() -> Self {
        Self {
            window_rect: Rect::from_xywh(30, 30, 680, 500),
            active: true,
            title: "untitled - Paint".to_string(),
            selected_tool: 6, // Pencil
            fg_color: Rgba::BLACK,
            bg_color: Rgba::WHITE,
            canvas_w: 512,
            canvas_h: 384,
            cursor_x: 0,
            cursor_y: 0,
            status_help: "For Help, click Help Topics on the Help Menu.".to_string(),
        }
    }
}

/// Emits exact Win32/uxtheme draw calls for `mspaint.exe`.
pub fn emit_paint_draws(era: ThemeEra, spec: &PaintDrawSpec) -> DrawList {
    let mut dl = DrawList::new();
    let client = dl.emit_window_chrome(
        era,
        spec.window_rect,
        &spec.title,
        "mspaint.exe,0",
        spec.active,
        true,
        true,
        true,
    );

    let after_menu = dl.emit_menu_bar(
        era,
        client,
        &["File", "Edit", "View", "Image", "Colors", "Help"],
        spec.active,
        None,
    );

    let status_h = 22;
    let colorbox_h = 46;
    let toolbox_w = 56;

    let work_bottom = (after_menu.bottom - status_h - colorbox_h).max(after_menu.top + 80);

    // Left 2-column 16-tool ToolBar box.
    let toolbox_rect = Rect::new(
        after_menu.left,
        after_menu.top,
        after_menu.left + toolbox_w,
        work_bottom,
    );
    dl.fill_rect(toolbox_rect, era.face_bg());
    dl.line(
        toolbox_rect.right - 1,
        toolbox_rect.top,
        toolbox_rect.right - 1,
        toolbox_rect.bottom,
        era.separator_color(),
        1,
    );

    for (idx, _tool_name) in PAINT_TOOLS.iter().enumerate() {
        let col = (idx % 2) as i32;
        let row = (idx / 2) as i32;
        let btn_rect = Rect::from_xywh(
            toolbox_rect.left + 3 + col * 25,
            toolbox_rect.top + 4 + row * 25,
            24,
            24,
        );
        let selected = spec.selected_tool == idx;
        if era.is_themed() {
            dl.draw_theme_bg(
                ThemeClass::ToolBar,
                TP_BUTTON,
                if selected { TS_CHECKED } else { TS_NORMAL },
                btn_rect,
            );
        } else {
            dl.draw_edge(btn_rect, EDGE_SUNKEN, BF_RECT);
        }
        let icon_id = format!("mspaint.exe,tool_{}", idx);
        dl.icon(btn_rect.deflate(4, 4), &icon_id);
    }

    // Tool option preview well below the 16 tool buttons.
    let opt_well = Rect::from_xywh(
        toolbox_rect.left + 6,
        toolbox_rect.top + 4 + 8 * 25 + 6,
        toolbox_w - 13,
        64,
    );
    dl.draw_edge(opt_well, EDGE_SUNKEN, BF_RECT);

    // Sunken canvas viewport + vertical & horizontal scrollbars.
    let vp_rect = Rect::new(toolbox_rect.right, after_menu.top, after_menu.right, work_bottom);
    let sb_size = 17;
    let canvas_area = Rect::new(
        vp_rect.left,
        vp_rect.top,
        (vp_rect.right - sb_size).max(vp_rect.left),
        (vp_rect.bottom - sb_size).max(vp_rect.top),
    );
    dl.draw_edge(canvas_area, EDGE_SUNKEN, BF_RECT);
    let inner_vp = canvas_area.deflate(2, 2);
    // Classic app workspace gray around white canvas.
    dl.fill_rect(inner_vp, Rgba::rgb(0x80, 0x80, 0x80));
    let cw = spec.canvas_w.min(inner_vp.width() - 8).max(16);
    let ch = spec.canvas_h.min(inner_vp.height() - 8).max(16);
    let white_canvas = Rect::from_xywh(inner_vp.left + 4, inner_vp.top + 4, cw, ch);
    dl.fill_rect(white_canvas, Rgba::WHITE);

    dl.emit_scrollbar_vert(
        era,
        Rect::new(canvas_area.right, vp_rect.top, vp_rect.right, canvas_area.bottom),
        55,
        0,
    );
    dl.emit_scrollbar_horz(
        era,
        Rect::new(vp_rect.left, canvas_area.bottom, canvas_area.right, vp_rect.bottom),
        65,
        0,
    );
    dl.fill_rect(
        Rect::new(canvas_area.right, canvas_area.bottom, vp_rect.right, vp_rect.bottom),
        era.face_bg(),
    );

    // Bottom 28-color ColorBox palette swatch bar.
    let colorbox_rect = Rect::new(
        after_menu.left,
        work_bottom,
        after_menu.right,
        work_bottom + colorbox_h,
    );
    dl.fill_rect(colorbox_rect, era.face_bg());
    dl.draw_theme_bg(
        ThemeClass::ToolBar,
        TP_SEPARATOR,
        0,
        Rect::new(colorbox_rect.left, colorbox_rect.top, colorbox_rect.right, colorbox_rect.top + 2),
    );

    // Active foreground / background dual swatch indicator.
    let active_well = Rect::from_xywh(colorbox_rect.left + 4, colorbox_rect.top + 6, 30, 32);
    dl.draw_edge(active_well, EDGE_SUNKEN, BF_RECT);
    dl.fill_rect(Rect::from_xywh(active_well.left + 11, active_well.top + 12, 14, 14), spec.bg_color);
    dl.fill_rect(Rect::from_xywh(active_well.left + 4, active_well.top + 5, 14, 14), spec.fg_color);

    // 2 rows x 14 columns = 28 palette swatches.
    for (idx, &swatch) in PAINT_PALETTE_28.iter().enumerate() {
        let row = (idx / 14) as i32;
        let col = (idx % 14) as i32;
        let sr = Rect::from_xywh(
            active_well.right + 4 + col * 16,
            colorbox_rect.top + 6 + row * 16,
            15,
            15,
        );
        dl.draw_edge(sr, EDGE_SUNKEN, BF_RECT);
        dl.fill_rect(sr.deflate(1, 1), swatch);
    }

    // Status bar.
    let status_rect = Rect::new(
        after_menu.left,
        colorbox_rect.bottom,
        after_menu.right,
        after_menu.bottom,
    );
    let coords = format!("{},{}", spec.cursor_x, spec.cursor_y);
    let dims = format!("{}x{}", spec.canvas_w, spec.canvas_h);
    dl.emit_status_bar(
        era,
        status_rect,
        &[(&spec.status_help, 0), (&coords, 88), (&dims, 88)],
        true,
    );

    dl
}
