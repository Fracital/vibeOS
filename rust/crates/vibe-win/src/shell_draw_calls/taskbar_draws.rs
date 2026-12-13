//! Exact Windows Taskbar (`explorer.exe` `tray.cpp`, `taskband.cpp`,
//! `traynot.cpp`, `trayclok.cpp`) draw-call emitters across Classic (95/98/2000),
//! XP Luna, Vista/7 Aero, and Windows 10/11.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::draw_op::{
    ControlVisualState, EdgeStyle, GradientDir, Rect, ShellDrawStream, ThemeClass, ThemePart,
    ThemeState, WindowsEdition, border_flags, palette, text_flags,
};

/// Docked screen edge of the Windows taskbar (`ABE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TaskbarEdge {
    #[default]
    Bottom,
    Top,
    Left,
    Right,
}

/// Visual state of a single TaskBand window button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TaskButtonState {
    #[default]
    Normal,
    Hot,
    Active,
    Pressed,
    Flashing,
}

impl TaskButtonState {
    /// Converts to the UxTheme state used by `TaskBand::Toolbar`.
    pub const fn to_theme_state(&self) -> ThemeState {
        match self {
            Self::Normal => ThemeState::Normal,
            Self::Hot => ThemeState::Hot,
            Self::Active => ThemeState::Checked,
            Self::Pressed => ThemeState::Pressed,
            Self::Flashing => ThemeState::HotChecked,
        }
    }
}

/// Quick Launch toolbar icon on the taskbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickLaunchIcon {
    pub id: String,
    pub icon_id: String,
    pub label: String,
    pub hovered: bool,
    pub pressed: bool,
}

/// Running application button inside the TaskBand (`taskband.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarWindowButton {
    pub hwnd: u32,
    pub title: String,
    pub icon_id: String,
    pub state: TaskButtonState,
    pub group_count: Option<u16>,
}

/// Notification area icon inside `TrayNotifyWnd` (`traynot.cpp`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayIconItem {
    pub id: String,
    pub icon_id: String,
    pub tooltip: String,
}

/// Complete taskbar state passed into [`emit_taskbar_draws`].
#[derive(Debug, Clone)]
pub struct TaskbarState {
    pub bounds: Rect,
    pub edge: TaskbarEdge,
    pub start_button_state: ControlVisualState,
    pub start_label: String,
    pub quick_launch: Vec<QuickLaunchIcon>,
    pub task_buttons: Vec<TaskbarWindowButton>,
    pub tray_icons: Vec<TrayIconItem>,
    pub show_tray_chevron: bool,
    pub clock_text: String,
    pub date_text: Option<String>,
}

impl TaskbarState {
    /// Builds a representative Windows XP Luna bottom taskbar at 1024x768.
    pub fn default_xp(screen_width: i32, screen_height: i32) -> Self {
        Self {
            bounds: Rect::from_xywh(0, screen_height - 30, screen_width, 30),
            edge: TaskbarEdge::Bottom,
            start_button_state: ControlVisualState::Normal,
            start_label: "start".to_string(),
            quick_launch: vec![
                QuickLaunchIcon {
                    id: "show_desktop".to_string(),
                    icon_id: "shell32_desktop".to_string(),
                    label: "Show Desktop".to_string(),
                    hovered: false,
                    pressed: false,
                },
                QuickLaunchIcon {
                    id: "ie".to_string(),
                    icon_id: "iexplore_icon".to_string(),
                    label: "Internet Explorer".to_string(),
                    hovered: false,
                    pressed: false,
                },
            ],
            task_buttons: vec![
                TaskbarWindowButton {
                    hwnd: 0x0001_0010,
                    title: "My Computer".to_string(),
                    icon_id: "shell32_mycomputer".to_string(),
                    state: TaskButtonState::Active,
                    group_count: None,
                },
                TaskbarWindowButton {
                    hwnd: 0x0001_0020,
                    title: "Untitled - Notepad".to_string(),
                    icon_id: "notepad_icon".to_string(),
                    state: TaskButtonState::Normal,
                    group_count: None,
                },
            ],
            tray_icons: vec![
                TrayIconItem {
                    id: "volume".to_string(),
                    icon_id: "sndvol32_speaker".to_string(),
                    tooltip: "Volume".to_string(),
                },
                TrayIconItem {
                    id: "network".to_string(),
                    icon_id: "netshell_lan".to_string(),
                    tooltip: "Local Area Connection".to_string(),
                },
            ],
            show_tray_chevron: true,
            clock_text: "12:00 PM".to_string(),
            date_text: None,
        }
    }
}

/// Emits the exact Windows GDI and UxTheme draw-call sequence for the taskbar
/// in strict Z-order.
pub fn emit_taskbar_draws(
    state: &TaskbarState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    if state.bounds.is_empty() {
        return;
    }

    match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::Win2000 => {
            emit_classic_taskbar(state, out);
        }
        WindowsEdition::WinXpLuna => {
            emit_xp_luna_taskbar(state, out);
        }
        WindowsEdition::WinVistaAero | WindowsEdition::Win7Aero => {
            emit_aero_taskbar(state, out);
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            emit_modern_taskbar(state, edition, out);
        }
    }
}

fn emit_classic_taskbar(state: &TaskbarState, out: &mut ShellDrawStream) {
    let b = state.bounds;

    // 1. Taskbar background + top 3D highlight line
    out.fill_rect(b, palette::COLOR_BTNFACE);
    out.line(b.left, b.top, b.right, b.top, palette::COLOR_BTNHIGHLIGHT, 1);

    // 2. Classic Start button
    let start_w = 56;
    let start_rect = Rect::from_xywh(b.left + 2, b.top + 3, start_w, b.height() - 5);
    let start_edge = match state.start_button_state {
        ControlVisualState::Pressed | ControlVisualState::Checked => EdgeStyle::Sunken,
        _ => EdgeStyle::Raised,
    };
    out.fill_rect(start_rect, palette::COLOR_BTNFACE);
    out.draw_edge(start_rect, start_edge, border_flags::BF_RECT);
    out.draw_icon_ex(
        "win_classic_flag",
        Rect::from_xywh(start_rect.left + 4, start_rect.top + 3, 16, 16),
        16,
    );
    let start_text = if state.start_label.eq_ignore_ascii_case("start") {
        "Start"
    } else {
        &state.start_label
    };
    out.ext_text_out(
        start_rect.left + 22,
        start_rect.top + 4,
        start_text,
        palette::COLOR_WINDOWTEXT,
        None,
        true,
        Some(start_rect),
    );

    // 3. Quick Launch bar
    let mut x = start_rect.right + 6;
    if !state.quick_launch.is_empty() {
        out.draw_edge(
            Rect::new(x, b.top + 4, x + 2, b.bottom - 4),
            EdgeStyle::Etched,
            border_flags::BF_LEFT,
        );
        x += 6;
        for ql in &state.quick_launch {
            let qr = Rect::from_xywh(x, b.top + 3, 22, b.height() - 6);
            if ql.pressed {
                out.draw_edge(qr, EdgeStyle::Sunken, border_flags::BF_RECT);
            } else if ql.hovered {
                out.draw_edge(qr, EdgeStyle::Raised, border_flags::BF_RECT);
            }
            out.draw_icon_ex(
                &ql.icon_id,
                Rect::from_xywh(qr.left + 3, qr.top + 3, 16, 16),
                16,
            );
            x += 24;
        }
        out.draw_edge(
            Rect::new(x + 2, b.top + 4, x + 4, b.bottom - 4),
            EdgeStyle::Etched,
            border_flags::BF_LEFT,
        );
        x += 8;
    }

    // 4. Tray notify sunken well (computed right-to-left)
    let tray_w = 56 + (state.tray_icons.len() as i32) * 18;
    let tray_rect = Rect::new(b.right - tray_w - 2, b.top + 3, b.right - 2, b.bottom - 2);

    // 5. TaskBand buttons
    let band_right = tray_rect.left - 4;
    if !state.task_buttons.is_empty() && band_right > x {
        let count = state.task_buttons.len() as i32;
        let btn_w = ((band_right - x - (count - 1) * 3) / count).clamp(40, 160);
        for btn in &state.task_buttons {
            let br = Rect::from_xywh(x, b.top + 3, btn_w, b.height() - 5);
            let edge = match btn.state {
                TaskButtonState::Active | TaskButtonState::Pressed => EdgeStyle::Sunken,
                _ => EdgeStyle::Raised,
            };
            out.fill_rect(br, palette::COLOR_BTNFACE);
            out.draw_edge(br, edge, border_flags::BF_RECT);
            out.draw_icon_ex(
                &btn.icon_id,
                Rect::from_xywh(br.left + 4, br.top + 3, 16, 16),
                16,
            );
            out.ext_text_out(
                br.left + 23,
                br.top + 4,
                &btn.title,
                palette::COLOR_WINDOWTEXT,
                None,
                matches!(btn.state, TaskButtonState::Active | TaskButtonState::Pressed),
                Some(br.inset(2, 1)),
            );
            x += btn_w + 3;
        }
    }

    // 6. Tray notify well + icons + clock
    out.draw_edge(tray_rect, EdgeStyle::Sunken, border_flags::BF_RECT);
    let mut tx = tray_rect.left + 4;
    for icon in &state.tray_icons {
        out.draw_icon_ex(
            &icon.icon_id,
            Rect::from_xywh(tx, tray_rect.top + 3, 16, 16),
            16,
        );
        tx += 18;
    }
    out.ext_text_out(
        tx + 4,
        tray_rect.top + 4,
        &state.clock_text,
        palette::COLOR_WINDOWTEXT,
        None,
        false,
        Some(tray_rect),
    );
}

fn emit_xp_luna_taskbar(state: &TaskbarState, out: &mut ShellDrawStream) {
    let b = state.bounds;

    // 1. Taskbar background + sizing bar (`tray.cpp`: TBP_BACKGROUND*, TBP_SIZINGBAR*)
    let (bg_part, sizing_part) = match state.edge {
        TaskbarEdge::Bottom => (ThemePart::BackgroundBottom, ThemePart::SizingBarBottom),
        TaskbarEdge::Top => (ThemePart::BackgroundTop, ThemePart::SizingBarTop),
        TaskbarEdge::Left => (ThemePart::BackgroundLeft, ThemePart::SizingBarLeft),
        TaskbarEdge::Right => (ThemePart::BackgroundRight, ThemePart::SizingBarRight),
    };
    out.draw_theme_background(ThemeClass::Taskbar, bg_part, ThemeState::Default, b);
    let sizing_rect = Rect::new(b.left, b.top, b.right, b.top + 2);
    out.draw_theme_background(ThemeClass::Taskbar, sizing_part, ThemeState::Default, sizing_rect);

    // 2. Green XP Luna Start Button (`Start::Button`)
    let start_w = 98;
    let start_rect = Rect::from_xywh(b.left, b.top, start_w, b.height());
    let start_st = state.start_button_state.to_theme_state();
    out.draw_theme_background(ThemeClass::Start, ThemePart::PushButton, start_st, start_rect);
    out.draw_icon_ex(
        "xp_start_flag",
        Rect::from_xywh(start_rect.left + 10, start_rect.top + 5, 20, 20),
        20,
    );
    out.draw_theme_text(
        ThemeClass::Start,
        ThemePart::PushButton,
        start_st,
        &state.start_label,
        Rect::new(start_rect.left + 34, start_rect.top + 2, start_rect.right - 8, start_rect.bottom - 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    // 3. Quick Launch toolbar
    let mut x = start_rect.right + 4;
    if !state.quick_launch.is_empty() {
        out.draw_theme_background(
            ThemeClass::Rebar,
            ThemePart::Gripper,
            ThemeState::Normal,
            Rect::from_xywh(x, b.top + 4, 6, b.height() - 8),
        );
        x += 8;
        for ql in &state.quick_launch {
            let qr = Rect::from_xywh(x, b.top + 3, 24, b.height() - 6);
            if ql.pressed || ql.hovered {
                let st = if ql.pressed {
                    ThemeState::Pressed
                } else {
                    ThemeState::Hot
                };
                out.draw_theme_background(ThemeClass::Toolbar, ThemePart::ToolbarButton, st, qr);
            }
            out.draw_icon_ex(
                &ql.icon_id,
                Rect::from_xywh(qr.left + 4, qr.top + 4, 16, 16),
                16,
            );
            x += 25;
        }
        x += 6;
    }

    // 4. TrayNotify well bounds (computed right-to-left)
    let chevron_w = if state.show_tray_chevron { 18 } else { 0 };
    let tray_w = chevron_w + (state.tray_icons.len() as i32) * 18 + 62;
    let tray_rect = Rect::new(b.right - tray_w, b.top, b.right, b.bottom);

    // 5. TaskBand buttons (`taskband.cpp`: TaskBand button + optional group count / flash)
    let band_right = tray_rect.left - 4;
    if !state.task_buttons.is_empty() && band_right > x {
        let count = state.task_buttons.len() as i32;
        let btn_w = ((band_right - x - (count - 1) * 2) / count).clamp(44, 158);
        for btn in &state.task_buttons {
            let br = Rect::from_xywh(x, b.top + 3, btn_w, b.height() - 5);
            let part = if matches!(btn.state, TaskButtonState::Flashing) {
                ThemePart::FlashButton
            } else {
                ThemePart::TaskbandButton
            };
            let st = btn.state.to_theme_state();
            out.draw_theme_background(ThemeClass::Taskband, part, st, br);
            out.draw_icon_ex(
                &btn.icon_id,
                Rect::from_xywh(br.left + 6, br.top + 4, 16, 16),
                16,
            );
            let text_left = if let Some(gc) = btn.group_count {
                let gc_text = format!("{}", gc);
                let gc_rect = Rect::from_xywh(br.left + 24, br.top + 2, 16, br.height() - 4);
                out.draw_theme_text(
                    ThemeClass::Taskband,
                    ThemePart::GroupCount,
                    ThemeState::Default,
                    &gc_text,
                    gc_rect,
                    text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
                );
                br.left + 42
            } else {
                br.left + 26
            };
            out.draw_theme_text(
                ThemeClass::Taskband,
                part,
                st,
                &btn.title,
                Rect::new(text_left, br.top + 2, br.right - 6, br.bottom - 2),
                text_flags::DT_LEFT
                    | text_flags::DT_VCENTER
                    | text_flags::DT_SINGLELINE
                    | text_flags::DT_END_ELLIPSIS,
            );
            x += btn_w + 2;
        }
    }

    // 6. TrayNotify background well (`traynot.cpp`: TRAYNOTIFY::TNP_BACKGROUND) + icons
    out.draw_theme_background(
        ThemeClass::TrayNotify,
        ThemePart::TrayBackground,
        ThemeState::Default,
        tray_rect,
    );
    let mut tx = tray_rect.left + 6;
    if state.show_tray_chevron {
        out.draw_theme_background(
            ThemeClass::Button,
            ThemePart::PushButton,
            ThemeState::Normal,
            Rect::from_xywh(tx, tray_rect.top + 6, 16, 18),
        );
        tx += 18;
    }
    for icon in &state.tray_icons {
        out.draw_icon_ex(
            &icon.icon_id,
            Rect::from_xywh(tx, tray_rect.top + 7, 16, 16),
            16,
        );
        tx += 18;
    }

    // 7. TrayClock (`trayclok.cpp`: CLOCK::CLP_TIME DrawThemeText)
    let clock_rect = Rect::new(tx + 4, tray_rect.top + 2, tray_rect.right - 6, tray_rect.bottom - 2);
    out.draw_theme_text(
        ThemeClass::Clock,
        ThemePart::ClockTime,
        ThemeState::Normal,
        &state.clock_text,
        clock_rect,
        text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
}

fn emit_aero_taskbar(state: &TaskbarState, out: &mut ShellDrawStream) {
    let b = state.bounds;

    // 1. Aero glass taskbar background
    out.draw_theme_background(
        ThemeClass::Taskbar,
        ThemePart::BackgroundBottom,
        ThemeState::Default,
        b,
    );
    out.gradient_fill(
        b,
        palette::AERO_TASKBAR_TOP,
        palette::AERO_TASKBAR_BOTTOM,
        GradientDir::Vertical,
    );

    // 2. Circular Windows 7 / Vista 54x54 BITMAP 6801 Start Orb centered at x = 2
    //    (overflows 7px above the 40px taskbar and clips cleanly at bottom)
    let orb_rect = Rect::from_xywh(b.left + 2, b.top + (b.height() - 54) / 2, 54, 54);
    out.draw_theme_background(
        ThemeClass::Start,
        ThemePart::StartOrb,
        state.start_button_state.to_theme_state(),
        orb_rect,
    );
    out.draw_icon_ex("aero_start_orb", orb_rect.inset(7, 7), 40);

    // 3. Superbar / TaskBand icon buttons
    let mut x = orb_rect.right + 4;
    for btn in &state.task_buttons {
        let br = Rect::from_xywh(x, b.top + 1, 60, b.height() - 2);
        out.draw_theme_background(
            ThemeClass::Taskband,
            ThemePart::TaskbandButton,
            btn.state.to_theme_state(),
            br,
        );
        out.draw_icon_ex(
            &btn.icon_id,
            Rect::from_xywh(br.left + 14, br.top + 3, 32, 32),
            32,
        );
        x += 62;
    }

    // 4. TrayNotify + Clock + Show Desktop glass sliver
    let show_desk_w = 14;
    let tray_w = (state.tray_icons.len() as i32) * 20 + 80;
    let tray_rect = Rect::new(
        b.right - show_desk_w - tray_w,
        b.top,
        b.right - show_desk_w,
        b.bottom,
    );
    out.draw_theme_background(
        ThemeClass::TrayNotify,
        ThemePart::TrayBackground,
        ThemeState::Default,
        tray_rect,
    );
    let mut tx = tray_rect.left + 8;
    for icon in &state.tray_icons {
        out.draw_icon_ex(
            &icon.icon_id,
            Rect::from_xywh(tx, tray_rect.top + (b.height() - 16) / 2, 16, 16),
            16,
        );
        tx += 20;
    }
    let clock_rect = Rect::new(tx + 4, tray_rect.top + 2, tray_rect.right - 4, tray_rect.bottom - 2);
    out.draw_theme_text(
        ThemeClass::Clock,
        ThemePart::ClockTime,
        ThemeState::Normal,
        &state.clock_text,
        clock_rect,
        text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
    let show_rect = Rect::new(b.right - show_desk_w, b.top, b.right, b.bottom);
    out.draw_theme_background(
        ThemeClass::Taskbar,
        ThemePart::ShowDesktopButton,
        ThemeState::Normal,
        show_rect,
    );
}

fn emit_modern_taskbar(
    state: &TaskbarState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    let b = state.bounds;
    let is_win11 = matches!(edition, WindowsEdition::Win11);
    let bg = if is_win11 {
        palette::WIN11_TASKBAR_BG
    } else {
        palette::WIN10_TASKBAR_BG
    };
    let accent = if is_win11 {
        palette::WIN11_ACCENT
    } else {
        palette::WIN10_ACCENT
    };

    // 1. Acrylic / Mica taskbar surface
    out.fill_rect(b, bg);
    out.line(b.left, b.top, b.right, b.top, palette::WIN11_BORDER, 1);

    // 2. Start + TaskBand buttons (centered in Win 11, left-aligned in Win 10)
    let btn_w = 44;
    let total_items = 1 + state.task_buttons.len() as i32;
    let mut x = if is_win11 {
        b.left + (b.width() - total_items * (btn_w + 4)) / 2
    } else {
        b.left
    };

    let start_rect = Rect::from_xywh(x, b.top + 2, btn_w, b.height() - 4);
    out.draw_theme_background(
        ThemeClass::Start,
        ThemePart::PushButton,
        state.start_button_state.to_theme_state(),
        start_rect,
    );
    out.draw_icon_ex(
        if is_win11 { "win11_logo" } else { "win10_logo" },
        Rect::from_xywh(start_rect.left + 10, start_rect.top + 6, 24, 24),
        24,
    );
    x += btn_w + 4;

    if !is_win11 {
        // Win10 search box
        let search_rect = Rect::from_xywh(x, b.top + 2, 220, b.height() - 4);
        out.draw_theme_background(
            ThemeClass::SearchBox,
            ThemePart::SearchEdit,
            ThemeState::Normal,
            search_rect,
        );
        x = search_rect.right + 6;
    }

    for btn in &state.task_buttons {
        let br = Rect::from_xywh(x, b.top + 2, btn_w, b.height() - 4);
        out.draw_theme_background(
            ThemeClass::Taskband,
            ThemePart::TaskbandButton,
            btn.state.to_theme_state(),
            br,
        );
        out.draw_icon_ex(
            &btn.icon_id,
            Rect::from_xywh(br.left + 10, br.top + 6, 24, 24),
            24,
        );
        if matches!(btn.state, TaskButtonState::Active | TaskButtonState::Pressed) {
            out.line(
                br.left + 12,
                br.bottom - 2,
                br.right - 12,
                br.bottom - 2,
                accent,
                3,
            );
        }
        x += btn_w + 4;
    }

    // 3. TrayNotify + Clock
    let tray_w = (state.tray_icons.len() as i32) * 24 + 84;
    let tray_rect = Rect::new(b.right - tray_w, b.top, b.right - 6, b.bottom);
    out.draw_theme_background(
        ThemeClass::TrayNotify,
        ThemePart::TrayBackground,
        ThemeState::Default,
        tray_rect,
    );
    let mut tx = tray_rect.left + 6;
    for icon in &state.tray_icons {
        out.draw_icon_ex(
            &icon.icon_id,
            Rect::from_xywh(tx, tray_rect.top + (b.height() - 16) / 2, 16, 16),
            16,
        );
        tx += 24;
    }
    let clock_rect = Rect::new(tx + 4, tray_rect.top + 2, tray_rect.right - 4, tray_rect.bottom - 2);
    out.draw_theme_text(
        ThemeClass::Clock,
        ThemePart::ClockTime,
        ThemeState::Normal,
        &state.clock_text,
        clock_rect,
        text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
}
