//! Exact Windows Explorer (`explorer.exe` / `shell32.dll` / `browseui.dll`)
//! draw-call emitters across Classic (95/98/2000), XP Luna, Vista/7 Aero, and
//! Windows 10/11.

use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::draw_op::{
    ControlVisualState, EdgeStyle, FrameControlType, GradientDir, Rect, ShellDrawStream,
    ThemeClass, ThemePart, ThemeState, WindowsEdition, border_flags, frame_control_state, palette,
    text_flags,
};

/// Single button or separator on the Explorer Standard Buttons toolbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerToolbarButton {
    pub label: String,
    pub icon_id: String,
    pub state: ControlVisualState,
    pub has_dropdown: bool,
    pub is_separator: bool,
}

impl ExplorerToolbarButton {
    /// Creates a normal toolbar button.
    pub fn button(label: &str, icon_id: &str, has_dropdown: bool) -> Self {
        Self {
            label: label.to_string(),
            icon_id: icon_id.to_string(),
            state: ControlVisualState::Normal,
            has_dropdown,
            is_separator: false,
        }
    }

    /// Creates a vertical toolbar separator.
    pub fn separator() -> Self {
        Self {
            label: String::new(),
            icon_id: String::new(),
            state: ControlVisualState::Normal,
            has_dropdown: false,
            is_separator: true,
        }
    }
}

/// Single task link or detail entry inside an XP Common Tasks card.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerTaskItem {
    pub label: String,
    pub icon_id: String,
    pub is_link: bool,
}

/// Collapsible card in the Windows XP Common Tasks left pane (`duiview.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerTaskGroup {
    pub title: String,
    pub is_special: bool,
    pub collapsed: bool,
    pub items: Vec<ExplorerTaskItem>,
}

/// Column definition for the Explorer right-hand Details ListView (`defview.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerColumn {
    pub title: String,
    pub width: i32,
    pub sort_ascending: Option<bool>,
    pub hovered: bool,
}

/// Row item displayed in the Explorer ListView.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerListItem {
    pub name: String,
    pub icon_id: String,
    pub size_text: String,
    pub kind_text: String,
    pub modified_text: String,
    pub selected: bool,
    pub focused: bool,
    pub hovered: bool,
}

/// Complete Explorer window UI state passed into [`emit_explorer_window_draws`].
#[derive(Debug, Clone)]
pub struct ExplorerWindowState {
    pub bounds: Rect,
    pub title: String,
    pub icon_id: String,
    pub active: bool,
    pub maximized: bool,
    pub min_btn: ControlVisualState,
    pub max_btn: ControlVisualState,
    pub close_btn: ControlVisualState,
    pub menu_items: Vec<String>,
    pub toolbar_buttons: Vec<ExplorerToolbarButton>,
    pub show_throbber: bool,
    pub address_path: String,
    pub address_focused: bool,
    pub go_button_state: ControlVisualState,
    pub search_query: String,
    pub task_groups: Vec<ExplorerTaskGroup>,
    pub nav_pane_items: Vec<String>,
    pub columns: Vec<ExplorerColumn>,
    pub items: Vec<ExplorerListItem>,
    pub status_text: String,
    pub zone_text: String,
}

impl ExplorerWindowState {
    /// Builds a representative Windows Explorer "My Computer" window state.
    pub fn default_xp_my_computer(bounds: Rect) -> Self {
        Self {
            bounds,
            title: "My Computer".to_string(),
            icon_id: "shell32_mycomputer".to_string(),
            active: true,
            maximized: false,
            min_btn: ControlVisualState::Normal,
            max_btn: ControlVisualState::Normal,
            close_btn: ControlVisualState::Normal,
            menu_items: vec![
                "File".to_string(),
                "Edit".to_string(),
                "View".to_string(),
                "Favorites".to_string(),
                "Tools".to_string(),
                "Help".to_string(),
            ],
            toolbar_buttons: vec![
                ExplorerToolbarButton::button("Back", "ie_back", true),
                ExplorerToolbarButton::button("Forward", "ie_forward", true),
                ExplorerToolbarButton::button("Up", "ie_up", false),
                ExplorerToolbarButton::separator(),
                ExplorerToolbarButton::button("Search", "ie_search", false),
                ExplorerToolbarButton::button("Folders", "ie_folders", false),
                ExplorerToolbarButton::separator(),
                ExplorerToolbarButton::button("Views", "ie_views", true),
            ],
            show_throbber: true,
            address_path: "My Computer".to_string(),
            address_focused: false,
            go_button_state: ControlVisualState::Normal,
            search_query: String::new(),
            task_groups: vec![
                ExplorerTaskGroup {
                    title: "System Tasks".to_string(),
                    is_special: true,
                    collapsed: false,
                    items: vec![
                        ExplorerTaskItem {
                            label: "View system information".to_string(),
                            icon_id: "shell32_sysinfo".to_string(),
                            is_link: true,
                        },
                        ExplorerTaskItem {
                            label: "Add or remove programs".to_string(),
                            icon_id: "shell32_addremove".to_string(),
                            is_link: true,
                        },
                        ExplorerTaskItem {
                            label: "Change a setting".to_string(),
                            icon_id: "shell32_controlpanel".to_string(),
                            is_link: true,
                        },
                    ],
                },
                ExplorerTaskGroup {
                    title: "Other Places".to_string(),
                    is_special: false,
                    collapsed: false,
                    items: vec![
                        ExplorerTaskItem {
                            label: "My Network Places".to_string(),
                            icon_id: "shell32_network".to_string(),
                            is_link: true,
                        },
                        ExplorerTaskItem {
                            label: "My Documents".to_string(),
                            icon_id: "shell32_mydocs".to_string(),
                            is_link: true,
                        },
                        ExplorerTaskItem {
                            label: "Control Panel".to_string(),
                            icon_id: "shell32_controlpanel".to_string(),
                            is_link: true,
                        },
                    ],
                },
                ExplorerTaskGroup {
                    title: "Details".to_string(),
                    is_special: false,
                    collapsed: false,
                    items: vec![
                        ExplorerTaskItem {
                            label: "My Computer".to_string(),
                            icon_id: String::new(),
                            is_link: false,
                        },
                        ExplorerTaskItem {
                            label: "System Folder".to_string(),
                            icon_id: String::new(),
                            is_link: false,
                        },
                    ],
                },
            ],
            nav_pane_items: vec![
                "Favorites".to_string(),
                "Desktop".to_string(),
                "Downloads".to_string(),
                "Libraries".to_string(),
                "Computer".to_string(),
                "Local Disk (C:)".to_string(),
                "Network".to_string(),
            ],
            columns: vec![
                ExplorerColumn {
                    title: "Name".to_string(),
                    width: 180,
                    sort_ascending: Some(true),
                    hovered: false,
                },
                ExplorerColumn {
                    title: "Type".to_string(),
                    width: 110,
                    sort_ascending: None,
                    hovered: false,
                },
                ExplorerColumn {
                    title: "Total Size".to_string(),
                    width: 85,
                    sort_ascending: None,
                    hovered: false,
                },
                ExplorerColumn {
                    title: "Free Space".to_string(),
                    width: 85,
                    sort_ascending: None,
                    hovered: false,
                },
            ],
            items: vec![
                ExplorerListItem {
                    name: "Local Disk (C:)".to_string(),
                    icon_id: "shell32_hdd".to_string(),
                    size_text: "40.0 GB".to_string(),
                    kind_text: "Local Disk".to_string(),
                    modified_text: "28.4 GB".to_string(),
                    selected: true,
                    focused: true,
                    hovered: false,
                },
                ExplorerListItem {
                    name: "CD Drive (D:)".to_string(),
                    icon_id: "shell32_cdrom".to_string(),
                    size_text: "650 MB".to_string(),
                    kind_text: "CD Drive".to_string(),
                    modified_text: "0 bytes".to_string(),
                    selected: false,
                    focused: false,
                    hovered: false,
                },
            ],
            status_text: "2 objects".to_string(),
            zone_text: "My Computer".to_string(),
        }
    }
}

/// Emits the exact Windows GDI and UxTheme draw-call sequence for an Explorer
/// window in strict paint Z-order for the chosen [`WindowsEdition`].
pub fn emit_explorer_window_draws(
    state: &ExplorerWindowState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    if state.bounds.is_empty() {
        return;
    }

    match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::Win2000 => {
            emit_classic_explorer(state, edition, out);
        }
        WindowsEdition::WinXpLuna => {
            emit_xp_luna_explorer(state, out);
        }
        WindowsEdition::WinVistaAero | WindowsEdition::Win7Aero => {
            emit_aero_explorer(state, edition, out);
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            emit_modern_explorer(state, edition, out);
        }
    }
}

fn emit_classic_explorer(
    state: &ExplorerWindowState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    let b = state.bounds;
    let frame = if state.maximized { 0 } else { 4 };
    let cap_h = 18;

    // 1. Window outer frame and 3D bevel
    out.fill_rect(b, palette::COLOR_BTNFACE);
    if !state.maximized {
        out.draw_edge(b, EdgeStyle::Raised, border_flags::BF_RECT);
    }

    // 2. Classic caption bar (solid navy on Win95, horizontal gradient on Win98/2k)
    let cap_rect = Rect::new(
        b.left + frame,
        b.top + frame,
        b.right - frame,
        b.top + frame + cap_h,
    );
    let (cap_start, cap_end, cap_fg) = if state.active {
        match edition {
            WindowsEdition::Win95 => (
                palette::COLOR_ACTIVECAPTION_95,
                palette::COLOR_ACTIVECAPTION_95,
                palette::COLOR_CAPTIONTEXT,
            ),
            WindowsEdition::Win98 => (
                palette::COLOR_ACTIVECAPTION_95,
                palette::COLOR_GRADIENTACTIVECAPTION_98,
                palette::COLOR_CAPTIONTEXT,
            ),
            _ => (
                palette::COLOR_ACTIVECAPTION_2K,
                palette::COLOR_GRADIENTACTIVECAPTION_2K,
                palette::COLOR_CAPTIONTEXT,
            ),
        }
    } else {
        (
            palette::COLOR_INACTIVECAPTION,
            palette::COLOR_GRADIENTINACTIVECAPTION,
            palette::COLOR_INACTIVECAPTIONTEXT,
        )
    };

    if matches!(edition, WindowsEdition::Win95) {
        out.fill_rect(cap_rect, cap_start);
    } else {
        out.gradient_fill(cap_rect, cap_start, cap_end, GradientDir::Horizontal);
    }

    // System icon + caption title
    let icon_rect = Rect::from_xywh(cap_rect.left + 2, cap_rect.top + 1, 16, 16);
    out.draw_icon_ex(&state.icon_id, icon_rect, 16);
    out.ext_text_out(
        icon_rect.right + 4,
        cap_rect.top + 3,
        &state.title,
        cap_fg,
        None,
        true,
        Some(cap_rect),
    );

    // Caption buttons via DrawFrameControl (Min, Max/Restore, Close)
    let btn_w = 16;
    let btn_h = 14;
    let btn_y = cap_rect.top + 2;
    let close_rect = Rect::from_xywh(cap_rect.right - btn_w - 2, btn_y, btn_w, btn_h);
    let max_rect = Rect::from_xywh(close_rect.left - btn_w - 2, btn_y, btn_w, btn_h);
    let min_rect = Rect::from_xywh(max_rect.left - btn_w, btn_y, btn_w, btn_h);

    out.draw_frame_control(
        min_rect,
        FrameControlType::Caption,
        classic_btn_flags(frame_control_state::DFCS_CAPTIONMIN, state.min_btn),
    );
    let max_kind = if state.maximized {
        frame_control_state::DFCS_CAPTIONRESTORE
    } else {
        frame_control_state::DFCS_CAPTIONMAX
    };
    out.draw_frame_control(
        max_rect,
        FrameControlType::Caption,
        classic_btn_flags(max_kind, state.max_btn),
    );
    out.draw_frame_control(
        close_rect,
        FrameControlType::Caption,
        classic_btn_flags(frame_control_state::DFCS_CAPTIONCLOSE, state.close_btn),
    );

    // 3. Menu bar
    let client_left = b.left + frame;
    let client_right = b.right - frame;
    let mut y = cap_rect.bottom + 1;
    let menu_h = 19;
    let menu_rect = Rect::new(client_left, y, client_right, y + menu_h);
    out.fill_rect(menu_rect, palette::COLOR_BTNFACE);
    let mut mx = menu_rect.left + 6;
    for item in &state.menu_items {
        out.ext_text_out(
            mx,
            menu_rect.top + 3,
            item,
            palette::COLOR_WINDOWTEXT,
            None,
            false,
            Some(menu_rect),
        );
        mx += (item.len() as i32) * 7 + 12;
    }
    if state.show_throbber {
        let throb_rect = Rect::from_xywh(menu_rect.right - 22, menu_rect.top + 1, 18, 17);
        out.draw_icon_ex("win_throbber_flag", throb_rect, 16);
    }
    y = menu_rect.bottom;
    out.draw_edge(
        Rect::new(client_left, y, client_right, y + 2),
        EdgeStyle::Etched,
        border_flags::BF_TOP,
    );
    y += 2;

    // 4. Standard Buttons toolbar
    let tb_h = 38;
    let tb_rect = Rect::new(client_left, y, client_right, y + tb_h);
    out.fill_rect(tb_rect, palette::COLOR_BTNFACE);
    let mut bx = tb_rect.left + 6;
    for btn in &state.toolbar_buttons {
        if btn.is_separator {
            out.draw_edge(
                Rect::new(bx + 2, tb_rect.top + 4, bx + 4, tb_rect.bottom - 4),
                EdgeStyle::Etched,
                border_flags::BF_LEFT,
            );
            bx += 8;
            continue;
        }
        let bw = if btn.has_dropdown { 56 } else { 46 };
        let br = Rect::from_xywh(bx, tb_rect.top + 2, bw, tb_h - 4);
        match btn.state {
            ControlVisualState::Hot => {
                out.draw_edge(br, EdgeStyle::Raised, border_flags::BF_RECT);
            }
            ControlVisualState::Pressed | ControlVisualState::Checked => {
                out.draw_edge(br, EdgeStyle::Sunken, border_flags::BF_RECT);
            }
            _ => {}
        }
        out.draw_icon_ex(
            &btn.icon_id,
            Rect::from_xywh(br.left + (bw - 16) / 2, br.top + 3, 16, 16),
            16,
        );
        out.ext_text_out(
            br.left + 4,
            br.top + 21,
            &btn.label,
            palette::COLOR_WINDOWTEXT,
            None,
            false,
            Some(br),
        );
        bx += bw + 2;
    }
    y = tb_rect.bottom;
    out.draw_edge(
        Rect::new(client_left, y, client_right, y + 2),
        EdgeStyle::Etched,
        border_flags::BF_TOP,
    );
    y += 2;

    // 5. Address bar
    let addr_h = 24;
    let addr_rect = Rect::new(client_left, y, client_right, y + addr_h);
    out.fill_rect(addr_rect, palette::COLOR_BTNFACE);
    out.ext_text_out(
        addr_rect.left + 6,
        addr_rect.top + 5,
        "Address",
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(addr_rect),
    );
    let go_w = 34;
    let combo_rect = Rect::new(
        addr_rect.left + 56,
        addr_rect.top + 2,
        addr_rect.right - go_w - 6,
        addr_rect.bottom - 2,
    );
    out.fill_rect(combo_rect, palette::COLOR_WINDOW);
    out.draw_edge(combo_rect, EdgeStyle::Sunken, border_flags::BF_RECT);
    out.draw_icon_ex(
        &state.icon_id,
        Rect::from_xywh(combo_rect.left + 3, combo_rect.top + 2, 16, 16),
        16,
    );
    out.ext_text_out(
        combo_rect.left + 22,
        combo_rect.top + 3,
        &state.address_path,
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(combo_rect),
    );
    let drop_rect = Rect::new(
        combo_rect.right - 18,
        combo_rect.top + 2,
        combo_rect.right - 2,
        combo_rect.bottom - 2,
    );
    out.draw_frame_control(
        drop_rect,
        FrameControlType::Scroll,
        frame_control_state::DFCS_SCROLLDOWN,
    );
    let go_rect = Rect::new(
        combo_rect.right + 4,
        addr_rect.top + 2,
        addr_rect.right - 2,
        addr_rect.bottom - 2,
    );
    out.draw_edge(go_rect, EdgeStyle::Raised, border_flags::BF_RECT);
    out.ext_text_out(
        go_rect.left + 8,
        go_rect.top + 3,
        "Go",
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(go_rect),
    );
    y = addr_rect.bottom + 2;

    // 6. Client ListView + Status Bar
    let status_h = 20;
    let list_rect = Rect::new(client_left, y, client_right, b.bottom - frame - status_h);
    out.set_clip(list_rect);
    out.fill_rect(list_rect, palette::COLOR_WINDOW);
    out.draw_edge(list_rect, EdgeStyle::Sunken, border_flags::BF_RECT);

    let inner = list_rect.inset(2, 2);
    let hdr_h = 20;
    let mut cx = inner.left;
    for col in &state.columns {
        let cr = Rect::from_xywh(cx, inner.top, col.width, hdr_h);
        out.fill_rect(cr, palette::COLOR_BTNFACE);
        out.draw_edge(cr, EdgeStyle::Raised, border_flags::BF_RECT);
        out.ext_text_out(
            cr.left + 6,
            cr.top + 4,
            &col.title,
            palette::COLOR_WINDOWTEXT,
            None,
            false,
            Some(cr),
        );
        cx += col.width;
    }

    emit_listview_rows(state, inner, hdr_h, false, out);
    out.clear_clip();

    // 7. Classic Status Bar
    let status_rect = Rect::new(
        client_left,
        b.bottom - frame - status_h,
        client_right,
        b.bottom - frame,
    );
    out.fill_rect(status_rect, palette::COLOR_BTNFACE);
    let zone_w = 130;
    let left_pane = Rect::new(
        status_rect.left + 2,
        status_rect.top + 2,
        status_rect.right - zone_w - 20,
        status_rect.bottom - 2,
    );
    out.draw_edge(left_pane, EdgeStyle::Sunken, border_flags::BF_RECT);
    out.ext_text_out(
        left_pane.left + 4,
        left_pane.top + 2,
        &state.status_text,
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(left_pane),
    );
    let right_pane = Rect::new(
        left_pane.right + 4,
        status_rect.top + 2,
        status_rect.right - 18,
        status_rect.bottom - 2,
    );
    out.draw_edge(right_pane, EdgeStyle::Sunken, border_flags::BF_RECT);
    out.ext_text_out(
        right_pane.left + 4,
        right_pane.top + 2,
        &state.zone_text,
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(right_pane),
    );
    let grip_rect = Rect::new(
        status_rect.right - 16,
        status_rect.top + 2,
        status_rect.right,
        status_rect.bottom,
    );
    out.draw_frame_control(
        grip_rect,
        FrameControlType::Scroll,
        frame_control_state::DFCS_SCROLLSIZEGRIP,
    );
}

fn emit_xp_luna_explorer(state: &ExplorerWindowState, out: &mut ShellDrawStream) {
    let b = state.bounds;
    let frame = if state.maximized { 0 } else { 4 };
    let cap_h = 30;
    let win_state = if state.active {
        ThemeState::Active
    } else {
        ThemeState::Inactive
    };

    // 1. UxTheme Window Chrome (WP_CAPTION / WP_MAXCAPTION, WP_FRAME*, WP_*BUTTON)
    let cap_part = if state.maximized {
        ThemePart::MaxCaption
    } else {
        ThemePart::Caption
    };
    let cap_rect = Rect::new(b.left, b.top, b.right, b.top + cap_h);
    out.draw_theme_background(ThemeClass::Window, cap_part, win_state, cap_rect);

    if !state.maximized {
        out.draw_theme_background(
            ThemeClass::Window,
            ThemePart::FrameLeft,
            win_state,
            Rect::new(b.left, cap_rect.bottom, b.left + frame, b.bottom - frame),
        );
        out.draw_theme_background(
            ThemeClass::Window,
            ThemePart::FrameRight,
            win_state,
            Rect::new(b.right - frame, cap_rect.bottom, b.right, b.bottom - frame),
        );
        out.draw_theme_background(
            ThemeClass::Window,
            ThemePart::FrameBottom,
            win_state,
            Rect::new(b.left, b.bottom - frame, b.right, b.bottom),
        );
    }

    // Window icon at (border + 4, (caption_h - 16) / 2) + UxTheme caption text at icon_x + 20
    let icon_rect = Rect::from_xywh(
        cap_rect.left + frame + 4,
        cap_rect.top + (cap_h - 16) / 2,
        16,
        16,
    );
    out.draw_icon_ex(&state.icon_id, icon_rect, 16);
    let title_rect = Rect::new(
        icon_rect.left + 20,
        cap_rect.top + 5,
        cap_rect.right - 80,
        cap_rect.bottom - 4,
    );
    out.draw_theme_text(
        ThemeClass::Window,
        cap_part,
        win_state,
        &state.title,
        title_rect,
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE | text_flags::DT_END_ELLIPSIS,
    );

    // XP Luna 21x21 caption buttons with exact 2px spacing
    let btn_sz = 21;
    let btn_y = cap_rect.top + 5;
    let close_rect = Rect::from_xywh(cap_rect.right - frame - 2 - btn_sz, btn_y, btn_sz, btn_sz);
    let max_rect = Rect::from_xywh(close_rect.left - btn_sz - 2, btn_y, btn_sz, btn_sz);
    let min_rect = Rect::from_xywh(max_rect.left - btn_sz - 2, btn_y, btn_sz, btn_sz);
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::MinButton,
        state.min_btn.to_theme_state(),
        min_rect,
    );
    out.draw_theme_background(
        ThemeClass::Window,
        if state.maximized {
            ThemePart::RestoreButton
        } else {
            ThemePart::MaxButton
        },
        state.max_btn.to_theme_state(),
        max_rect,
    );
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::CloseButton,
        state.close_btn.to_theme_state(),
        close_rect,
    );

    let client_left = b.left + frame;
    let client_right = b.right - frame;
    let mut y = cap_rect.bottom;

    // 2. Rebar Band 0: Menu Bar ("File Edit View Favorites Tools Help") + Throbber flag
    let menu_h = 22;
    let menu_rect = Rect::new(client_left, y, client_right, y + menu_h);
    out.draw_theme_background(ThemeClass::Rebar, ThemePart::Band, ThemeState::Normal, menu_rect);
    out.draw_theme_background(
        ThemeClass::Rebar,
        ThemePart::Gripper,
        ThemeState::Normal,
        Rect::from_xywh(menu_rect.left + 2, menu_rect.top + 3, 6, menu_h - 6),
    );
    let mut mx = menu_rect.left + 12;
    for item in &state.menu_items {
        let item_w = (item.len() as i32) * 7 + 12;
        let item_rect = Rect::from_xywh(mx, menu_rect.top + 1, item_w, menu_h - 2);
        out.draw_theme_text(
            ThemeClass::Menu,
            ThemePart::MenuBarItem,
            ThemeState::Normal,
            item,
            item_rect,
            text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        mx += item_w;
    }
    if state.show_throbber {
        let throb_rect = Rect::from_xywh(menu_rect.right - 36, menu_rect.top, 36, menu_h);
        out.fill_rect(throb_rect, palette::COLOR_WINDOW);
        out.draw_icon_ex(
            "xp_throbber_flag",
            Rect::from_xywh(throb_rect.left + 10, throb_rect.top + 3, 16, 16),
            16,
        );
    }
    y = menu_rect.bottom;

    // 3. Rebar Band 1: Standard Buttons Toolbar (Back/Forward/Up/Search/Folders/Views)
    let tb_h = 38;
    let tb_rect = Rect::new(client_left, y, client_right, y + tb_h);
    out.draw_theme_background(ThemeClass::Rebar, ThemePart::Band, ThemeState::Normal, tb_rect);
    out.draw_theme_background(
        ThemeClass::Rebar,
        ThemePart::Gripper,
        ThemeState::Normal,
        Rect::from_xywh(tb_rect.left + 2, tb_rect.top + 4, 6, tb_h - 8),
    );
    let mut bx = tb_rect.left + 12;
    for btn in &state.toolbar_buttons {
        if btn.is_separator {
            out.draw_theme_background(
                ThemeClass::Toolbar,
                ThemePart::Separator,
                ThemeState::Normal,
                Rect::from_xywh(bx, tb_rect.top + 4, 6, tb_h - 8),
            );
            bx += 8;
            continue;
        }
        let bw = if btn.has_dropdown { 68 } else { 58 };
        let btn_rect = Rect::from_xywh(bx, tb_rect.top + 2, bw, tb_h - 4);
        let part = if btn.has_dropdown {
            ThemePart::SplitButton
        } else {
            ThemePart::ToolbarButton
        };
        out.draw_theme_background(
            ThemeClass::Toolbar,
            part,
            btn.state.to_theme_state(),
            btn_rect,
        );
        if btn.has_dropdown {
            out.draw_theme_background(
                ThemeClass::Toolbar,
                ThemePart::SplitButtonDropdown,
                btn.state.to_theme_state(),
                Rect::new(btn_rect.right - 12, btn_rect.top, btn_rect.right, btn_rect.bottom),
            );
        }
        out.draw_icon_ex(
            &btn.icon_id,
            Rect::from_xywh(btn_rect.left + 4, btn_rect.top + 5, 24, 24),
            24,
        );
        out.draw_theme_text(
            ThemeClass::Toolbar,
            part,
            btn.state.to_theme_state(),
            &btn.label,
            Rect::new(btn_rect.left + 30, btn_rect.top, btn_rect.right - 12, btn_rect.bottom),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        bx += bw + 2;
    }
    y = tb_rect.bottom;

    // 4. Rebar Band 2: Address Bar ("Address" + Edit/ComboBox + green "Go" button)
    let addr_h = 26;
    let addr_rect = Rect::new(client_left, y, client_right, y + addr_h);
    out.draw_theme_background(ThemeClass::Rebar, ThemePart::Band, ThemeState::Normal, addr_rect);
    out.ext_text_out(
        addr_rect.left + 8,
        addr_rect.top + 6,
        "Address",
        palette::COLOR_GRAYTEXT,
        None,
        false,
        Some(addr_rect),
    );
    let go_w = 50;
    let combo_rect = Rect::new(
        addr_rect.left + 58,
        addr_rect.top + 3,
        addr_rect.right - go_w - 6,
        addr_rect.bottom - 3,
    );
    let edit_state = if state.address_focused {
        ThemeState::Focused
    } else {
        ThemeState::Normal
    };
    out.draw_theme_background(ThemeClass::Edit, ThemePart::EditText, edit_state, combo_rect);
    out.draw_icon_ex(
        &state.icon_id,
        Rect::from_xywh(combo_rect.left + 3, combo_rect.top + 2, 16, 16),
        16,
    );
    out.ext_text_out(
        combo_rect.left + 22,
        combo_rect.top + 3,
        &state.address_path,
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(combo_rect),
    );
    let drop_rect = Rect::new(
        combo_rect.right - 18,
        combo_rect.top + 1,
        combo_rect.right - 1,
        combo_rect.bottom - 1,
    );
    out.draw_theme_background(
        ThemeClass::ComboBox,
        ThemePart::ComboDropdownButton,
        ThemeState::Normal,
        drop_rect,
    );

    let go_rect = Rect::new(
        combo_rect.right + 4,
        addr_rect.top + 2,
        addr_rect.right - 4,
        addr_rect.bottom - 2,
    );
    out.draw_theme_background(
        ThemeClass::Toolbar,
        ThemePart::ToolbarButton,
        state.go_button_state.to_theme_state(),
        go_rect,
    );
    out.draw_icon_ex(
        "xp_go_green_arrow",
        Rect::from_xywh(go_rect.left + 3, go_rect.top + 3, 16, 16),
        16,
    );
    out.draw_theme_text(
        ThemeClass::Toolbar,
        ThemePart::ToolbarButton,
        state.go_button_state.to_theme_state(),
        "Go",
        Rect::new(go_rect.left + 22, go_rect.top, go_rect.right, go_rect.bottom),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
    y = addr_rect.bottom;

    // 5. Split Client Area: XP Common Tasks Blue Left Pane + White Right ListView
    let status_h = 22;
    let body_bottom = b.bottom - frame - status_h;
    let pane_w = 200.min((client_right - client_left) / 3);
    let task_pane_rect = Rect::new(client_left, y, client_left + pane_w, body_bottom);

    out.set_clip(task_pane_rect);
    out.gradient_fill(
        task_pane_rect,
        palette::XP_LUNA_TASKPANE_TOP,
        palette::XP_LUNA_TASKPANE_BOTTOM,
        GradientDir::Vertical,
    );

    let mut gy = task_pane_rect.top + 12;
    for group in &state.task_groups {
        let head_h = 25;
        let head_rect = Rect::new(
            task_pane_rect.left + 12,
            gy,
            task_pane_rect.right - 12,
            gy + head_h,
        );
        let (head_part, collapse_part, expand_part, body_part) = if group.is_special {
            (
                ThemePart::SpecialGroupHead,
                ThemePart::SpecialGroupCollapse,
                ThemePart::SpecialGroupExpand,
                ThemePart::SpecialGroupBackground,
            )
        } else {
            (
                ThemePart::NormalGroupHead,
                ThemePart::NormalGroupCollapse,
                ThemePart::NormalGroupExpand,
                ThemePart::NormalGroupBackground,
            )
        };

        out.draw_theme_background(ThemeClass::ExplorerBar, head_part, ThemeState::Normal, head_rect);
        out.draw_theme_text(
            ThemeClass::ExplorerBar,
            head_part,
            ThemeState::Normal,
            &group.title,
            Rect::new(head_rect.left + 10, head_rect.top, head_rect.right - 24, head_rect.bottom),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        let chevron_part = if group.collapsed {
            expand_part
        } else {
            collapse_part
        };
        out.draw_theme_background(
            ThemeClass::ExplorerBar,
            chevron_part,
            ThemeState::Normal,
            Rect::from_xywh(head_rect.right - 22, head_rect.top + 3, 18, 18),
        );

        gy = head_rect.bottom;
        if !group.collapsed {
            let item_h = 20;
            let body_h = (group.items.len() as i32) * item_h + 12;
            let body_rect = Rect::new(head_rect.left, gy, head_rect.right, gy + body_h);
            out.draw_theme_background(
                ThemeClass::ExplorerBar,
                body_part,
                ThemeState::Normal,
                body_rect,
            );
            let mut iy = body_rect.top + 6;
            for item in &group.items {
                let text_x = if !item.icon_id.is_empty() {
                    out.draw_icon_ex(
                        &item.icon_id,
                        Rect::from_xywh(body_rect.left + 10, iy + 2, 16, 16),
                        16,
                    );
                    body_rect.left + 30
                } else {
                    body_rect.left + 10
                };
                let color = if item.is_link {
                    palette::XP_LUNA_TASK_LINK
                } else {
                    palette::XP_LUNA_TASK_TEXT
                };
                out.ext_text_out(
                    text_x,
                    iy + 3,
                    &item.label,
                    color,
                    None,
                    !item.is_link && iy == body_rect.top + 6,
                    Some(body_rect),
                );
                iy += item_h;
            }
            gy = body_rect.bottom + 12;
        } else {
            gy += 12;
        }
    }
    out.clear_clip();

    // 6. White Right ListView with HEADER::HP_HEADERITEM columns
    let list_rect = Rect::new(task_pane_rect.right, y, client_right, body_bottom);
    out.set_clip(list_rect);
    out.fill_rect(list_rect, palette::COLOR_WINDOW);

    let hdr_h = 22;
    let mut cx = list_rect.left;
    for col in &state.columns {
        let col_rect = Rect::from_xywh(cx, list_rect.top, col.width, hdr_h);
        let col_state = if col.hovered {
            ThemeState::Hot
        } else {
            ThemeState::Normal
        };
        out.draw_theme_background(ThemeClass::Header, ThemePart::HeaderItem, col_state, col_rect);
        out.draw_theme_text(
            ThemeClass::Header,
            ThemePart::HeaderItem,
            col_state,
            &col.title,
            Rect::new(col_rect.left + 6, col_rect.top, col_rect.right - 14, col_rect.bottom),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        if col.sort_ascending.is_some() {
            out.draw_theme_background(
                ThemeClass::Header,
                ThemePart::HeaderSortArrow,
                ThemeState::Normal,
                Rect::from_xywh(col_rect.right - 14, col_rect.top + 6, 10, 10),
            );
        }
        cx += col.width;
    }

    emit_listview_rows(state, list_rect, hdr_h, true, out);
    out.clear_clip();

    // 7. Status Bar (STATUS::SP_PANE + SP_GRIPPER)
    let status_rect = Rect::new(client_left, body_bottom, client_right, b.bottom - frame);
    let zone_w = 140;
    let main_pane = Rect::new(
        status_rect.left,
        status_rect.top,
        status_rect.right - zone_w - 18,
        status_rect.bottom,
    );
    out.draw_theme_background(ThemeClass::Status, ThemePart::Pane, ThemeState::Normal, main_pane);
    out.draw_theme_text(
        ThemeClass::Status,
        ThemePart::Pane,
        ThemeState::Normal,
        &state.status_text,
        main_pane.inset(6, 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    let zone_pane = Rect::new(
        main_pane.right,
        status_rect.top,
        status_rect.right - 18,
        status_rect.bottom,
    );
    out.draw_theme_background(ThemeClass::Status, ThemePart::Pane, ThemeState::Normal, zone_pane);
    out.draw_icon_ex(
        &state.icon_id,
        Rect::from_xywh(zone_pane.left + 4, zone_pane.top + 3, 16, 16),
        16,
    );
    out.draw_theme_text(
        ThemeClass::Status,
        ThemePart::Pane,
        ThemeState::Normal,
        &state.zone_text,
        Rect::new(zone_pane.left + 24, zone_pane.top + 2, zone_pane.right - 4, zone_pane.bottom - 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    let grip_rect = Rect::new(
        status_rect.right - 18,
        status_rect.top,
        status_rect.right,
        status_rect.bottom,
    );
    out.draw_theme_background(
        ThemeClass::Status,
        ThemePart::StatusGripper,
        ThemeState::Normal,
        grip_rect,
    );
}

fn emit_aero_explorer(
    state: &ExplorerWindowState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    let b = state.bounds;
    let frame = if state.maximized { 0 } else { 8 };
    let cap_h = if state.maximized { 22 } else { 29 };
    let win_state = if state.active {
        ThemeState::Active
    } else {
        ThemeState::Inactive
    };

    // 1. Vista/7 Aero Glass Window Frame + Caption (SM_CXSIZEFRAME=4 + SM_CXPADDEDBORDER=4 = 8px)
    let glass_top_h = cap_h + 36;
    let glass_rect = Rect::new(b.left, b.top, b.right, b.top + glass_top_h);
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::AeroGlassBackground,
        win_state,
        glass_rect,
    );
    out.gradient_fill(
        glass_rect,
        palette::AERO_GLASS_TOP,
        palette::AERO_GLASS_BOTTOM,
        GradientDir::Vertical,
    );

    let cap_rect = Rect::new(b.left, b.top, b.right, b.top + cap_h);
    out.draw_theme_background(ThemeClass::Window, ThemePart::Caption, win_state, cap_rect);
    if !state.maximized {
        out.draw_theme_background(
            ThemeClass::Window,
            ThemePart::FrameLeft,
            win_state,
            Rect::new(b.left, cap_rect.bottom, b.left + frame, b.bottom - frame),
        );
        out.draw_theme_background(
            ThemeClass::Window,
            ThemePart::FrameRight,
            win_state,
            Rect::new(b.right - frame, cap_rect.bottom, b.right, b.bottom - frame),
        );
        out.draw_theme_background(
            ThemeClass::Window,
            ThemePart::FrameBottom,
            win_state,
            Rect::new(b.left, b.bottom - frame, b.right, b.bottom),
        );
    }

    // Exact 16x16 Aero titlebar icon at (border + 2, (cap_h - 16) / 2) = (10, 6) restored
    let icon_rect = Rect::from_xywh(
        b.left + frame + 2,
        b.top + (cap_h - 16) / 2,
        16,
        16,
    );
    out.draw_icon_ex(&state.icon_id, icon_rect, 16);
    let title_rect = Rect::new(
        icon_rect.left + 20,
        b.top + 4,
        b.right - frame - 100,
        b.top + cap_h - 2,
    );
    out.draw_theme_text(
        ThemeClass::Window,
        ThemePart::Caption,
        win_state,
        &state.title,
        title_rect,
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE | text_flags::DT_END_ELLIPSIS,
    );

    // Exact Aero Glass joined caption button capsule (26 + 26 + 44 x 18 normal / 20 maximized)
    let btn_y = b.top + 1;
    let btn_h = if state.maximized { 20 } else { 18 };
    let close_rect = Rect::from_xywh(b.right - frame - 44, btn_y, 44, btn_h);
    let max_rect = Rect::from_xywh(close_rect.left - 26, btn_y, 26, btn_h);
    let min_rect = Rect::from_xywh(max_rect.left - 26, btn_y, 26, btn_h);
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::MinButton,
        state.min_btn.to_theme_state(),
        min_rect,
    );
    out.draw_theme_background(
        ThemeClass::Window,
        if state.maximized {
            ThemePart::RestoreButton
        } else {
            ThemePart::MaxButton
        },
        state.max_btn.to_theme_state(),
        max_rect,
    );
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::CloseButton,
        state.close_btn.to_theme_state(),
        close_rect,
    );

    // 2. Breadcrumb Address Bar + Search Box inside glass extension
    let client_left = b.left + frame;
    let client_right = b.right - frame;
    let nav_y = cap_rect.bottom + 2;
    let nav_h = 28;
    // Back / Forward Aero round buttons
    out.draw_theme_background(
        ThemeClass::Toolbar,
        ThemePart::ToolbarButton,
        ThemeState::Normal,
        Rect::from_xywh(client_left + 4, nav_y + 1, 26, 26),
    );
    out.draw_icon_ex(
        "aero_back",
        Rect::from_xywh(client_left + 9, nav_y + 6, 16, 16),
        16,
    );
    out.draw_theme_background(
        ThemeClass::Toolbar,
        ThemePart::ToolbarButton,
        ThemeState::Normal,
        Rect::from_xywh(client_left + 32, nav_y + 1, 26, 26),
    );
    out.draw_icon_ex(
        "aero_forward",
        Rect::from_xywh(client_left + 37, nav_y + 6, 16, 16),
        16,
    );

    let search_w = 210;
    let crumb_rect = Rect::new(
        client_left + 64,
        nav_y + 2,
        client_right - search_w - 10,
        nav_y + nav_h - 2,
    );
    out.draw_theme_background(
        ThemeClass::AddressBand,
        ThemePart::Band,
        ThemeState::Normal,
        crumb_rect,
    );
    let mut seg_x = crumb_rect.left + 6;
    for seg in state.address_path.split('\\').filter(|s| !s.is_empty()) {
        let seg_w = (seg.len() as i32) * 7 + 18;
        let seg_rect = Rect::from_xywh(seg_x, crumb_rect.top + 1, seg_w, crumb_rect.height() - 2);
        out.draw_theme_background(
            ThemeClass::BreadcrumbBar,
            ThemePart::BreadcrumbItem,
            ThemeState::Normal,
            seg_rect,
        );
        out.draw_theme_text(
            ThemeClass::BreadcrumbBar,
            ThemePart::BreadcrumbItem,
            ThemeState::Normal,
            seg,
            seg_rect.inset(4, 1),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        seg_x += seg_w + 2;
    }

    let search_rect = Rect::new(
        crumb_rect.right + 8,
        nav_y + 2,
        client_right - 4,
        nav_y + nav_h - 2,
    );
    out.draw_theme_background(
        ThemeClass::SearchBox,
        ThemePart::SearchEdit,
        ThemeState::Normal,
        search_rect,
    );
    let search_label = if state.search_query.is_empty() {
        "Search"
    } else {
        &state.search_query
    };
    out.draw_theme_text(
        ThemeClass::SearchBox,
        ThemePart::SearchEdit,
        ThemeState::Normal,
        search_label,
        search_rect.inset(6, 1),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    // 3. Aero Command Bar (Organize, Include in library, Share with, Burn, New folder)
    let cmd_y = glass_rect.bottom;
    let cmd_h = 31;
    let cmd_rect = Rect::new(client_left, cmd_y, client_right, cmd_y + cmd_h);
    out.draw_theme_background(
        ThemeClass::CommandModule,
        ThemePart::CommandBarBackground,
        ThemeState::Normal,
        cmd_rect,
    );
    let cmd_labels: &[&str] = if matches!(edition, WindowsEdition::WinVistaAero) {
        &["Organize", "Views", "System properties", "Uninstall or change a program"]
    } else {
        &["Organize", "System properties", "Uninstall or change a program", "Map network drive"]
    };
    let mut cmx = cmd_rect.left + 8;
    for label in cmd_labels {
        let cw = (label.len() as i32) * 7 + 16;
        let cr = Rect::from_xywh(cmx, cmd_rect.top + 3, cw, cmd_h - 6);
        out.draw_theme_background(
            ThemeClass::CommandModule,
            ThemePart::CommandBarButton,
            ThemeState::Normal,
            cr,
        );
        out.draw_theme_text(
            ThemeClass::CommandModule,
            ThemePart::CommandBarButton,
            ThemeState::Normal,
            label,
            cr,
            text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        cmx += cw + 4;
    }

    // 4. Navigation Pane + Right ListView + Details Footer
    let footer_h = 44;
    let body_top = cmd_rect.bottom;
    let body_bottom = b.bottom - frame - footer_h;
    let nav_w = 185.min((client_right - client_left) / 3);
    let nav_rect = Rect::new(client_left, body_top, client_left + nav_w, body_bottom);
    out.fill_rect(nav_rect, palette::AERO_NAVPANE_BG);
    let mut ny = nav_rect.top + 8;
    for item in &state.nav_pane_items {
        let ir = Rect::from_xywh(nav_rect.left + 6, ny, nav_rect.width() - 12, 22);
        out.draw_theme_background(
            ThemeClass::Navigation,
            ThemePart::NavPaneItem,
            ThemeState::Normal,
            ir,
        );
        out.draw_icon_ex(
            "shell32_folder",
            Rect::from_xywh(ir.left + 4, ir.top + 3, 16, 16),
            16,
        );
        out.ext_text_out(
            ir.left + 24,
            ir.top + 4,
            item,
            palette::COLOR_WINDOWTEXT,
            None,
            false,
            Some(ir),
        );
        ny += 23;
    }
    out.line(
        nav_rect.right,
        body_top,
        nav_rect.right,
        body_bottom,
        palette::AERO_SPLITTER,
        1,
    );

    let list_rect = Rect::new(nav_rect.right + 1, body_top, client_right, body_bottom);
    out.set_clip(list_rect);
    out.fill_rect(list_rect, palette::COLOR_WINDOW);
    let hdr_h = 24;
    let mut cx = list_rect.left;
    for col in &state.columns {
        let col_rect = Rect::from_xywh(cx, list_rect.top, col.width, hdr_h);
        out.draw_theme_background(
            ThemeClass::Header,
            ThemePart::HeaderItem,
            ThemeState::Normal,
            col_rect,
        );
        out.draw_theme_text(
            ThemeClass::Header,
            ThemePart::HeaderItem,
            ThemeState::Normal,
            &col.title,
            col_rect.inset(6, 2),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        cx += col.width;
    }
    emit_listview_rows(state, list_rect, hdr_h, true, out);
    out.clear_clip();

    // 5. Details Pane / Status Footer
    let footer_rect = Rect::new(client_left, body_bottom, client_right, b.bottom - frame);
    out.draw_theme_background(ThemeClass::Status, ThemePart::Pane, ThemeState::Normal, footer_rect);
    out.draw_icon_ex(
        &state.icon_id,
        Rect::from_xywh(footer_rect.left + 12, footer_rect.top + 6, 32, 32),
        32,
    );
    out.draw_theme_text(
        ThemeClass::Status,
        ThemePart::Pane,
        ThemeState::Normal,
        &state.status_text,
        Rect::new(footer_rect.left + 54, footer_rect.top + 8, footer_rect.right - 20, footer_rect.bottom - 8),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
}

fn emit_modern_explorer(
    state: &ExplorerWindowState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    let b = state.bounds;
    let is_win11 = matches!(edition, WindowsEdition::Win11);
    let border_color = if is_win11 {
        palette::WIN11_BORDER
    } else if state.active {
        palette::WIN10_BORDER
    } else {
        palette::WIN10_BORDER_INACTIVE
    };
    let title_bg = if is_win11 {
        palette::WIN11_MICA_BG
    } else if state.active {
        palette::WIN10_TITLEBAR_ACTIVE
    } else {
        palette::WIN10_TITLEBAR_INACTIVE
    };

    // 1. Flat / Mica outer frame + exact 1px border
    out.fill_rect(b, title_bg);
    if !state.maximized {
        out.line(b.left, b.top, b.right, b.top, border_color, 1);
        out.line(b.left, b.bottom, b.right, b.bottom, border_color, 1);
        out.line(b.left, b.top, b.left, b.bottom, border_color, 1);
        out.line(b.right, b.top, b.right, b.bottom, border_color, 1);
    }

    let cap_h = 32;
    let border = if state.maximized { 0 } else { 1 };
    let cap_rect = Rect::new(b.left + border, b.top + border, b.right - border, b.top + cap_h);
    out.fill_rect(cap_rect, title_bg);
    // Exact 16x16 icon at (8, 8) vertically centered in the 32px caption
    out.draw_icon_ex(
        &state.icon_id,
        Rect::from_xywh(b.left + 8, b.top + 8, 16, 16),
        16,
    );
    out.ext_text_out(
        b.left + 28,
        b.top + 9,
        &state.title,
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(cap_rect),
    );

    // Exact 46x32 modern flat caption buttons
    let bw = 46;
    let close_rect = Rect::from_xywh(cap_rect.right - bw, b.top + border, bw, cap_h);
    let max_rect = Rect::from_xywh(close_rect.left - bw, b.top + border, bw, cap_h);
    let min_rect = Rect::from_xywh(max_rect.left - bw, b.top + border, bw, cap_h);
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::MinButton,
        state.min_btn.to_theme_state(),
        min_rect,
    );
    out.draw_theme_background(
        ThemeClass::Window,
        if state.maximized {
            ThemePart::RestoreButton
        } else {
            ThemePart::MaxButton
        },
        state.max_btn.to_theme_state(),
        max_rect,
    );
    out.draw_theme_background(
        ThemeClass::Window,
        ThemePart::CloseButton,
        state.close_btn.to_theme_state(),
        close_rect,
    );

    let client_left = b.left + 1;
    let client_right = b.right - 1;
    let mut y = cap_rect.bottom;

    // 2. Win10 Ribbon OR Win11 Command Bar
    if is_win11 {
        let cmd_h = 44;
        let cmd_rect = Rect::new(client_left, y, client_right, y + cmd_h);
        out.draw_theme_background(
            ThemeClass::CommandModule,
            ThemePart::CommandBarBackground,
            ThemeState::Normal,
            cmd_rect,
        );
        let actions = ["New", "Cut", "Copy", "Paste", "Rename", "Delete", "Sort", "View"];
        let mut ax = cmd_rect.left + 12;
        for act in actions {
            let aw = (act.len() as i32) * 7 + 20;
            let ar = Rect::from_xywh(ax, cmd_rect.top + 6, aw, cmd_h - 12);
            out.draw_theme_background(
                ThemeClass::CommandModule,
                ThemePart::CommandBarButton,
                ThemeState::Normal,
                ar,
            );
            out.draw_theme_text(
                ThemeClass::CommandModule,
                ThemePart::CommandBarButton,
                ThemeState::Normal,
                act,
                ar,
                text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
            );
            ax += aw + 6;
        }
        y = cmd_rect.bottom;
    } else {
        // Win10 Ribbon tabs (File, Home, Share, View) + Ribbon group strip
        let tab_h = 26;
        let tab_rect = Rect::new(client_left, y, client_right, y + tab_h);
        out.fill_rect(tab_rect, palette::WIN10_RIBBON_BG);
        let tabs = ["File", "Home", "Share", "View"];
        let mut tx = tab_rect.left + 4;
        for (idx, tab) in tabs.iter().enumerate() {
            let tr = Rect::from_xywh(tx, tab_rect.top, 56, tab_h);
            let st = if idx == 1 {
                ThemeState::Selected
            } else {
                ThemeState::Normal
            };
            out.draw_theme_background(ThemeClass::Ribbon, ThemePart::RibbonTab, st, tr);
            out.draw_theme_text(
                ThemeClass::Ribbon,
                ThemePart::RibbonTab,
                st,
                tab,
                tr,
                text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
            );
            tx += 58;
        }
        y = tab_rect.bottom;
        let grp_h = 64;
        let grp_rect = Rect::new(client_left, y, client_right, y + grp_h);
        out.draw_theme_background(
            ThemeClass::Ribbon,
            ThemePart::RibbonGroup,
            ThemeState::Normal,
            grp_rect,
        );
        y = grp_rect.bottom;
    }

    // 3. Modern Breadcrumb Address Bar + Search Box
    let addr_h = 34;
    let addr_rect = Rect::new(client_left, y, client_right, y + addr_h);
    out.fill_rect(addr_rect, palette::COLOR_WINDOW);
    let search_w = 210;
    let crumb_rect = Rect::new(
        addr_rect.left + 84,
        addr_rect.top + 4,
        addr_rect.right - search_w - 14,
        addr_rect.bottom - 4,
    );
    out.draw_theme_background(
        ThemeClass::BreadcrumbBar,
        ThemePart::BreadcrumbItem,
        ThemeState::Normal,
        crumb_rect,
    );
    out.draw_theme_text(
        ThemeClass::BreadcrumbBar,
        ThemePart::BreadcrumbItem,
        ThemeState::Normal,
        &state.address_path,
        crumb_rect.inset(8, 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    let search_rect = Rect::new(
        crumb_rect.right + 8,
        addr_rect.top + 4,
        addr_rect.right - 8,
        addr_rect.bottom - 4,
    );
    out.draw_theme_background(
        ThemeClass::SearchBox,
        ThemePart::SearchEdit,
        ThemeState::Normal,
        search_rect,
    );
    y = addr_rect.bottom;

    // 4. Navigation Pane + ListView + Status Bar
    let status_h = 24;
    let body_bottom = b.bottom - 1 - status_h;
    let nav_w = 190.min((client_right - client_left) / 3);
    let nav_rect = Rect::new(client_left, y, client_left + nav_w, body_bottom);
    out.fill_rect(
        nav_rect,
        if is_win11 {
            palette::WIN11_SURFACE
        } else {
            palette::COLOR_WINDOW
        },
    );
    let mut ny = nav_rect.top + 8;
    for item in &state.nav_pane_items {
        let ir = Rect::from_xywh(nav_rect.left + 8, ny, nav_rect.width() - 16, 24);
        out.draw_theme_background(
            ThemeClass::Navigation,
            ThemePart::NavPaneItem,
            ThemeState::Normal,
            ir,
        );
        out.ext_text_out(
            ir.left + 24,
            ir.top + 4,
            item,
            palette::COLOR_WINDOWTEXT,
            None,
            false,
            Some(ir),
        );
        ny += 26;
    }

    let list_rect = Rect::new(nav_rect.right + 1, y, client_right, body_bottom);
    out.set_clip(list_rect);
    out.fill_rect(list_rect, palette::COLOR_WINDOW);
    let hdr_h = 26;
    let mut cx = list_rect.left;
    for col in &state.columns {
        let col_rect = Rect::from_xywh(cx, list_rect.top, col.width, hdr_h);
        out.draw_theme_background(
            ThemeClass::Header,
            ThemePart::HeaderItem,
            ThemeState::Normal,
            col_rect,
        );
        out.draw_theme_text(
            ThemeClass::Header,
            ThemePart::HeaderItem,
            ThemeState::Normal,
            &col.title,
            col_rect.inset(8, 2),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );
        cx += col.width;
    }
    emit_listview_rows(state, list_rect, hdr_h, true, out);
    out.clear_clip();

    // 5. Status Bar
    let status_rect = Rect::new(client_left, body_bottom, client_right, b.bottom - 1);
    out.draw_theme_background(ThemeClass::Status, ThemePart::Pane, ThemeState::Normal, status_rect);
    out.draw_theme_text(
        ThemeClass::Status,
        ThemePart::Pane,
        ThemeState::Normal,
        &state.status_text,
        status_rect.inset(10, 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
}

fn emit_listview_rows(
    state: &ExplorerWindowState,
    list_rect: Rect,
    hdr_h: i32,
    themed: bool,
    out: &mut ShellDrawStream,
) {
    let row_h = 20;
    let mut ry = list_rect.top + hdr_h + 2;
    for item in &state.items {
        let row_rect = Rect::new(list_rect.left + 2, ry, list_rect.right - 2, ry + row_h);
        if themed {
            let item_state = if item.selected && item.focused {
                ThemeState::Selected
            } else if item.selected {
                ThemeState::SelectedNotFocus
            } else if item.hovered {
                ThemeState::Hot
            } else {
                ThemeState::Normal
            };
            if item_state != ThemeState::Normal {
                out.draw_theme_background(
                    ThemeClass::ListView,
                    ThemePart::ListItem,
                    item_state,
                    row_rect,
                );
            }
        } else if item.selected {
            out.fill_rect(row_rect, palette::COLOR_HIGHLIGHT);
        }

        let fg = if item.selected && !themed {
            palette::COLOR_HIGHLIGHTTEXT
        } else {
            palette::COLOR_WINDOWTEXT
        };

        out.draw_icon_ex(
            &item.icon_id,
            Rect::from_xywh(row_rect.left + 4, row_rect.top + 2, 16, 16),
            16,
        );
        let col0_w = state.columns.first().map(|c| c.width).unwrap_or(180);
        let col1_w = state.columns.get(1).map(|c| c.width).unwrap_or(110);
        let col2_w = state.columns.get(2).map(|c| c.width).unwrap_or(85);

        out.ext_text_out(
            row_rect.left + 24,
            row_rect.top + 3,
            &item.name,
            fg,
            None,
            false,
            Some(row_rect),
        );
        out.ext_text_out(
            row_rect.left + col0_w + 6,
            row_rect.top + 3,
            &item.kind_text,
            fg,
            None,
            false,
            Some(row_rect),
        );
        out.ext_text_out(
            row_rect.left + col0_w + col1_w + 6,
            row_rect.top + 3,
            &item.size_text,
            fg,
            None,
            false,
            Some(row_rect),
        );
        out.ext_text_out(
            row_rect.left + col0_w + col1_w + col2_w + 6,
            row_rect.top + 3,
            &item.modified_text,
            fg,
            None,
            false,
            Some(row_rect),
        );

        ry += row_h;
    }
}

const fn classic_btn_flags(base: u32, state: ControlVisualState) -> u32 {
    match state {
        ControlVisualState::Pressed => base | frame_control_state::DFCS_PUSHED,
        ControlVisualState::Disabled => base | frame_control_state::DFCS_INACTIVE,
        ControlVisualState::Hot => base | frame_control_state::DFCS_HOT,
        _ => base,
    }
}
