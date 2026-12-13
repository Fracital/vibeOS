//! Exact Windows Start Menu (`explorer.exe` `startmnu.cpp` and `desktop2/`
//! `deskhost.cpp`, `userpane.cpp`, `sfthost.cpp`, `moreprog.cpp`, `logoff.cpp`)
//! draw-call emitters across Classic (95/98/2000), XP Luna 5-pane, Vista/7 Aero,
//! and Windows 10/11.

use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::draw_op::{
    EdgeStyle, FrameControlType, GradientDir, Rect, ShellDrawStream, ThemeClass, ThemePart,
    ThemeState, WindowsEdition, border_flags, frame_control_state, palette, text_flags,
};

/// Single entry inside a Start Menu column or Classic Start Menu list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuEntry {
    pub label: String,
    pub subtitle: Option<String>,
    pub icon_id: String,
    pub has_submenu: bool,
    pub is_separator: bool,
    pub hovered: bool,
    pub bold: bool,
}

impl StartMenuEntry {
    /// Creates a standard menu entry.
    pub fn item(label: &str, icon_id: &str, has_submenu: bool, bold: bool) -> Self {
        Self {
            label: label.to_string(),
            subtitle: None,
            icon_id: icon_id.to_string(),
            has_submenu,
            is_separator: false,
            hovered: false,
            bold,
        }
    }

    /// Creates a pinned entry with a subtitle (e.g. "Internet / Internet Explorer").
    pub fn pinned(label: &str, subtitle: &str, icon_id: &str) -> Self {
        Self {
            label: label.to_string(),
            subtitle: Some(subtitle.to_string()),
            icon_id: icon_id.to_string(),
            has_submenu: false,
            is_separator: false,
            hovered: false,
            bold: true,
        }
    }

    /// Creates a horizontal menu separator.
    pub fn separator() -> Self {
        Self {
            label: String::new(),
            subtitle: None,
            icon_id: String::new(),
            has_submenu: false,
            is_separator: true,
            hovered: false,
            bold: false,
        }
    }
}

/// Complete Start Menu UI state passed into [`emit_start_menu_draws`].
#[derive(Debug, Clone)]
pub struct StartMenuState {
    pub bounds: Rect,
    pub user_name: String,
    pub user_avatar_icon: String,
    pub banner_text: String,
    pub pinned_programs: Vec<StartMenuEntry>,
    pub mru_programs: Vec<StartMenuEntry>,
    pub places_items: Vec<StartMenuEntry>,
    pub classic_items: Vec<StartMenuEntry>,
    pub all_programs_hovered: bool,
    pub logoff_hovered: bool,
    pub shutdown_hovered: bool,
    pub search_placeholder: String,
}

impl StartMenuState {
    /// Builds a representative Windows XP Luna Start Menu state.
    pub fn default_xp(bounds: Rect) -> Self {
        Self {
            bounds,
            user_name: "Administrator".to_string(),
            user_avatar_icon: "xp_avatar_chess".to_string(),
            banner_text: "Windows 2000 Professional".to_string(),
            pinned_programs: vec![
                StartMenuEntry::pinned("Internet", "Internet Explorer", "iexplore_icon"),
                StartMenuEntry::pinned("E-mail", "Outlook Express", "msimn_icon"),
            ],
            mru_programs: vec![
                StartMenuEntry::item("Notepad", "notepad_icon", false, false),
                StartMenuEntry::item("Paint", "mspaint_icon", false, false),
                StartMenuEntry::item("Command Prompt", "cmd_icon", false, false),
                StartMenuEntry::item("Windows Media Player", "wmplayer_icon", false, false),
            ],
            places_items: vec![
                StartMenuEntry::item("My Documents", "shell32_mydocs", false, true),
                StartMenuEntry::item("My Pictures", "shell32_mypics", false, true),
                StartMenuEntry::item("My Music", "shell32_mymusic", false, true),
                StartMenuEntry::item("My Computer", "shell32_mycomputer", false, true),
                StartMenuEntry::separator(),
                StartMenuEntry::item("Control Panel", "shell32_controlpanel", false, false),
                StartMenuEntry::item("Printers and Faxes", "shell32_printers", false, false),
                StartMenuEntry::separator(),
                StartMenuEntry::item("Help and Support", "shell32_help", false, false),
                StartMenuEntry::item("Search", "shell32_search", false, false),
                StartMenuEntry::item("Run...", "shell32_run", false, false),
            ],
            classic_items: vec![
                StartMenuEntry::item("Programs", "shell32_programs", true, false),
                StartMenuEntry::item("Documents", "shell32_mydocs", true, false),
                StartMenuEntry::item("Settings", "shell32_controlpanel", true, false),
                StartMenuEntry::item("Search", "shell32_search", true, false),
                StartMenuEntry::item("Help", "shell32_help", false, false),
                StartMenuEntry::item("Run...", "shell32_run", false, false),
                StartMenuEntry::separator(),
                StartMenuEntry::item("Log Off Administrator...", "shell32_logoff", false, false),
                StartMenuEntry::item("Shut Down...", "shell32_shutdown", false, false),
            ],
            all_programs_hovered: false,
            logoff_hovered: false,
            shutdown_hovered: false,
            search_placeholder: "Search programs and files".to_string(),
        }
    }
}

/// Emits the exact Windows GDI and UxTheme draw-call sequence for the Start Menu
/// in strict Z-order.
pub fn emit_start_menu_draws(
    state: &StartMenuState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    if state.bounds.is_empty() {
        return;
    }

    match edition {
        WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::Win2000 => {
            emit_classic_start_menu(state, edition, out);
        }
        WindowsEdition::WinXpLuna => {
            emit_xp_luna_start_menu(state, out);
        }
        WindowsEdition::WinVistaAero | WindowsEdition::Win7Aero => {
            emit_aero_start_menu(state, out);
        }
        WindowsEdition::Win10 | WindowsEdition::Win11 => {
            emit_modern_start_menu(state, edition, out);
        }
    }
}

fn emit_classic_start_menu(
    state: &StartMenuState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    let b = state.bounds;

    // 1. Raised 3D classic menu frame
    out.fill_rect(b, palette::COLOR_BTNFACE);
    out.draw_edge(b, EdgeStyle::Raised, border_flags::BF_RECT);

    // 2. Left vertical sidebar banner (21px wide)
    let banner_w = 21;
    let banner_rect = Rect::new(b.left + 3, b.top + 3, b.left + 3 + banner_w, b.bottom - 3);
    match edition {
        WindowsEdition::Win95 => {
            out.fill_rect(banner_rect, palette::COLOR_BTNSHADOW);
        }
        WindowsEdition::Win98 => {
            out.gradient_fill(
                banner_rect,
                palette::COLOR_ACTIVECAPTION_95,
                palette::COLOR_GRADIENTACTIVECAPTION_98,
                GradientDir::Vertical,
            );
        }
        _ => {
            out.gradient_fill(
                banner_rect,
                palette::COLOR_ACTIVECAPTION_2K,
                palette::COLOR_GRADIENTACTIVECAPTION_2K,
                GradientDir::Vertical,
            );
        }
    }
    out.ext_text_out(
        banner_rect.left + 3,
        banner_rect.bottom - 12,
        &state.banner_text,
        palette::COLOR_CAPTIONTEXT,
        None,
        true,
        Some(banner_rect),
    );

    // 3. Single-column menu items
    let list_left = banner_rect.right + 2;
    let list_right = b.right - 3;
    let mut y = b.top + 4;
    for entry in &state.classic_items {
        if entry.is_separator {
            out.draw_edge(
                Rect::new(list_left + 2, y + 3, list_right - 2, y + 5),
                EdgeStyle::Etched,
                border_flags::BF_TOP,
            );
            y += 9;
            continue;
        }
        let item_h = 32;
        let ir = Rect::new(list_left, y, list_right, y + item_h);
        let fg = if entry.hovered {
            out.fill_rect(ir, palette::COLOR_HIGHLIGHT);
            palette::COLOR_HIGHLIGHTTEXT
        } else {
            palette::COLOR_WINDOWTEXT
        };
        out.draw_icon_ex(
            &entry.icon_id,
            Rect::from_xywh(ir.left + 6, ir.top + 4, 24, 24),
            24,
        );
        out.ext_text_out(
            ir.left + 36,
            ir.top + 9,
            &entry.label,
            fg,
            None,
            entry.bold,
            Some(ir),
        );
        if entry.has_submenu {
            out.draw_frame_control(
                Rect::from_xywh(ir.right - 14, ir.top + 10, 12, 12),
                FrameControlType::Menu,
                frame_control_state::DFCS_MENUARROW,
            );
        }
        y += item_h;
    }
}

fn emit_xp_luna_start_menu(state: &StartMenuState, out: &mut ShellDrawStream) {
    let b = state.bounds;

    // Exact NT 5.1 desktop2/ 5-pane geometry:
    // Top: SPP_USERPANE (64px)
    // Middle-left top: SPP_PROGLIST (white)
    // Middle-left bottom: SPP_MOREPROGRAMS (36px)
    // Middle-right: SPP_PLACESLIST (light blue)
    // Bottom: SPP_LOGOFF (40px)
    let user_h = 64;
    let logoff_h = 40;
    let more_h = 36;
    let left_w = (b.width() * 190) / 380;

    let user_rect = Rect::new(b.left, b.top, b.right, b.top + user_h);
    let logoff_rect = Rect::new(b.left, b.bottom - logoff_h, b.right, b.bottom);
    let mid_top = user_rect.bottom;
    let mid_bottom = logoff_rect.top;
    let prog_rect = Rect::new(b.left, mid_top, b.left + left_w, mid_bottom - more_h);
    let more_rect = Rect::new(b.left, prog_rect.bottom, b.left + left_w, mid_bottom);
    let places_rect = Rect::new(b.left + left_w, mid_top, b.right, mid_bottom);

    // 1. Pane 1: SPP_USERPANE (`userpane.cpp`)
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::UserPane,
        ThemeState::Default,
        user_rect,
    );
    let pic_frame = Rect::from_xywh(user_rect.left + 8, user_rect.top + 8, 48, 48);
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::UserPicture,
        ThemeState::Default,
        pic_frame,
    );
    out.draw_icon_ex(&state.user_avatar_icon, pic_frame.inset(2, 2), 44);
    let uname_rect = Rect::new(
        pic_frame.right + 10,
        user_rect.top + 16,
        user_rect.right - 12,
        user_rect.bottom - 16,
    );
    out.draw_theme_text(
        ThemeClass::StartPanel,
        ThemePart::UserPane,
        ThemeState::Default,
        &state.user_name,
        uname_rect,
        text_flags::DT_LEFT
            | text_flags::DT_VCENTER
            | text_flags::DT_SINGLELINE
            | text_flags::DT_NOPREFIX
            | text_flags::DT_END_ELLIPSIS,
    );

    // 2. Pane 2: SPP_PROGLIST (`sfthost.cpp`)
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::ProgList,
        ThemeState::Default,
        prog_rect,
    );
    let mut py = prog_rect.top + 8;
    for entry in &state.pinned_programs {
        let ir = Rect::new(prog_rect.left + 6, py, prog_rect.right - 6, py + 36);
        let fg = if entry.hovered {
            out.fill_rect(ir, palette::XP_LUNA_SELECTION);
            palette::COLOR_HIGHLIGHTTEXT
        } else {
            palette::COLOR_WINDOWTEXT
        };
        out.draw_icon_ex(
            &entry.icon_id,
            Rect::from_xywh(ir.left + 4, ir.top + 2, 32, 32),
            32,
        );
        out.ext_text_out(
            ir.left + 42,
            ir.top + 4,
            &entry.label,
            fg,
            None,
            true,
            Some(ir),
        );
        if let Some(sub) = &entry.subtitle {
            let sub_fg = if entry.hovered {
                palette::COLOR_HIGHLIGHTTEXT
            } else {
                palette::COLOR_GRAYTEXT
            };
            out.ext_text_out(ir.left + 42, ir.top + 19, sub, sub_fg, None, false, Some(ir));
        }
        py += 38;
    }

    // Separator between pinned and MRU list (`SPP_PROGLISTSEPARATOR`)
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::ProgListSeparator,
        ThemeState::Default,
        Rect::new(prog_rect.left + 12, py + 2, prog_rect.right - 12, py + 5),
    );
    py += 10;

    for entry in &state.mru_programs {
        let ir = Rect::new(prog_rect.left + 6, py, prog_rect.right - 6, py + 34);
        let fg = if entry.hovered {
            out.fill_rect(ir, palette::XP_LUNA_SELECTION);
            palette::COLOR_HIGHLIGHTTEXT
        } else {
            palette::COLOR_WINDOWTEXT
        };
        out.draw_icon_ex(
            &entry.icon_id,
            Rect::from_xywh(ir.left + 4, ir.top + 1, 32, 32),
            32,
        );
        out.ext_text_out(
            ir.left + 42,
            ir.top + 10,
            &entry.label,
            fg,
            None,
            entry.bold,
            Some(ir),
        );
        py += 36;
    }

    // 3. Pane 3: SPP_MOREPROGRAMS (`moreprog.cpp`)
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::MorePrograms,
        ThemeState::Default,
        more_rect,
    );
    let arrow_state = if state.all_programs_hovered {
        ThemeState::Hot
    } else {
        ThemeState::Normal
    };
    out.draw_theme_text(
        ThemeClass::StartPanel,
        ThemePart::MorePrograms,
        arrow_state,
        "All Programs",
        Rect::new(more_rect.left + 36, more_rect.top + 6, more_rect.right - 34, more_rect.bottom - 6),
        text_flags::DT_RIGHT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::MoreProgramsArrow,
        arrow_state,
        Rect::from_xywh(more_rect.right - 28, more_rect.top + 7, 22, 22),
    );

    // 4. Pane 4: SPP_PLACESLIST (`specfldr.cpp`)
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::PlacesList,
        ThemeState::Default,
        places_rect,
    );
    let mut ry = places_rect.top + 8;
    for entry in &state.places_items {
        if entry.is_separator {
            out.draw_theme_background(
                ThemeClass::StartPanel,
                ThemePart::PlacesListSeparator,
                ThemeState::Default,
                Rect::new(places_rect.left + 12, ry + 3, places_rect.right - 12, ry + 5),
            );
            ry += 9;
            continue;
        }
        let ir = Rect::new(places_rect.left + 6, ry, places_rect.right - 6, ry + 28);
        let fg = if entry.hovered {
            out.fill_rect(ir, palette::XP_LUNA_SELECTION);
            palette::COLOR_HIGHLIGHTTEXT
        } else {
            palette::COLOR_ACTIVECAPTION_2K
        };
        out.draw_icon_ex(
            &entry.icon_id,
            Rect::from_xywh(ir.left + 4, ir.top + 2, 24, 24),
            24,
        );
        out.ext_text_out(
            ir.left + 34,
            ir.top + 7,
            &entry.label,
            fg,
            None,
            entry.bold,
            Some(ir),
        );
        ry += 29;
    }

    // 5. Pane 5: SPP_LOGOFF + SPP_LOGOFFBUTTONS (`logoff.cpp`)
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::Logoff,
        ThemeState::Default,
        logoff_rect,
    );
    let shutdown_btn_rect = Rect::from_xywh(logoff_rect.right - 134, logoff_rect.top + 8, 24, 24);
    let logoff_btn_rect = Rect::from_xywh(shutdown_btn_rect.left - 86, logoff_rect.top + 8, 24, 24);

    let logoff_st = if state.logoff_hovered {
        ThemeState::Hot
    } else {
        ThemeState::Normal
    };
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::LogoffButtons,
        logoff_st,
        logoff_btn_rect,
    );
    out.draw_icon_ex("xp_logoff_key", logoff_btn_rect.inset(2, 2), 20);
    out.draw_theme_text(
        ThemeClass::StartPanel,
        ThemePart::Logoff,
        logoff_st,
        "Log Off",
        Rect::from_xywh(logoff_btn_rect.right + 4, logoff_rect.top + 8, 52, 24),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    let shutdown_st = if state.shutdown_hovered {
        ThemeState::Hot
    } else {
        ThemeState::Normal
    };
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::LogoffButtons,
        shutdown_st,
        shutdown_btn_rect,
    );
    out.draw_icon_ex("xp_turnoff_power", shutdown_btn_rect.inset(2, 2), 20);
    out.draw_theme_text(
        ThemeClass::StartPanel,
        ThemePart::Logoff,
        shutdown_st,
        "Turn Off Computer",
        Rect::new(shutdown_btn_rect.right + 4, logoff_rect.top + 8, logoff_rect.right - 8, logoff_rect.bottom - 8),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
}

fn emit_aero_start_menu(state: &StartMenuState, out: &mut ShellDrawStream) {
    let b = state.bounds;

    // 1. Aero Glass outer frame
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::Preview,
        ThemeState::Default,
        b,
    );
    out.gradient_fill(
        b,
        palette::AERO_TASKBAR_TOP,
        palette::AERO_TASKBAR_BOTTOM,
        GradientDir::Vertical,
    );

    let left_w = (b.width() * 250) / 405;
    let search_h = 34;
    let more_h = 28;
    let prog_rect = Rect::new(
        b.left + 8,
        b.top + 8,
        b.left + left_w,
        b.bottom - search_h - more_h - 12,
    );
    let more_rect = Rect::new(prog_rect.left, prog_rect.bottom, prog_rect.right, prog_rect.bottom + more_h);
    let search_rect = Rect::new(prog_rect.left, more_rect.bottom + 4, prog_rect.right, b.bottom - 8);
    let places_rect = Rect::new(prog_rect.right + 8, b.top + 36, b.right - 8, b.bottom - 44);
    let logoff_rect = Rect::new(places_rect.left, places_rect.bottom + 6, places_rect.right, b.bottom - 8);

    // 2. Left white programs column + All Programs + Search box
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::ProgList,
        ThemeState::Default,
        prog_rect,
    );
    let mut py = prog_rect.top + 6;
    for entry in state.pinned_programs.iter().chain(state.mru_programs.iter()) {
        let ir = Rect::new(prog_rect.left + 4, py, prog_rect.right - 4, py + 32);
        out.draw_icon_ex(
            &entry.icon_id,
            Rect::from_xywh(ir.left + 4, ir.top + 4, 24, 24),
            24,
        );
        out.ext_text_out(
            ir.left + 34,
            ir.top + 8,
            &entry.label,
            palette::COLOR_WINDOWTEXT,
            None,
            entry.bold,
            Some(ir),
        );
        py += 34;
    }

    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::MorePrograms,
        ThemeState::Normal,
        more_rect,
    );
    out.draw_theme_text(
        ThemeClass::StartPanel,
        ThemePart::MorePrograms,
        ThemeState::Normal,
        "All Programs",
        more_rect.inset(10, 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    out.draw_theme_background(
        ThemeClass::SearchBox,
        ThemePart::SearchEdit,
        ThemeState::Normal,
        search_rect,
    );
    out.draw_theme_text(
        ThemeClass::SearchBox,
        ThemePart::SearchEdit,
        ThemeState::Normal,
        &state.search_placeholder,
        search_rect.inset(8, 2),
        text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );

    // 3. Right translucent Places column + Floating user picture + Shut down split button
    let pic_rect = Rect::from_xywh(
        places_rect.left + (places_rect.width() - 48) / 2,
        b.top - 16,
        48,
        48,
    );
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::UserPicture,
        ThemeState::Default,
        pic_rect,
    );
    out.draw_icon_ex(&state.user_avatar_icon, pic_rect.inset(2, 2), 44);

    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::PlacesList,
        ThemeState::Default,
        places_rect,
    );
    let mut ry = places_rect.top + 6;
    for entry in &state.places_items {
        if entry.is_separator {
            out.draw_theme_background(
                ThemeClass::StartPanel,
                ThemePart::PlacesListSeparator,
                ThemeState::Default,
                Rect::new(places_rect.left + 8, ry + 3, places_rect.right - 8, ry + 5),
            );
            ry += 9;
            continue;
        }
        out.ext_text_out(
            places_rect.left + 10,
            ry + 4,
            &entry.label,
            palette::COLOR_CAPTIONTEXT,
            None,
            false,
            Some(places_rect),
        );
        ry += 24;
    }

    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::Logoff,
        ThemeState::Default,
        logoff_rect,
    );
    out.draw_theme_background(
        ThemeClass::StartPanel,
        ThemePart::LogoffButtons,
        if state.shutdown_hovered {
            ThemeState::Hot
        } else {
            ThemeState::Normal
        },
        logoff_rect.inset(4, 4),
    );
    out.draw_theme_text(
        ThemeClass::StartPanel,
        ThemePart::LogoffButtons,
        ThemeState::Normal,
        "Shut down",
        logoff_rect.inset(8, 4),
        text_flags::DT_CENTER | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
    );
}

fn emit_modern_start_menu(
    state: &StartMenuState,
    edition: WindowsEdition,
    out: &mut ShellDrawStream,
) {
    let b = state.bounds;
    let is_win11 = matches!(edition, WindowsEdition::Win11);

    if is_win11 {
        // Windows 11 centered rounded Mica Start Menu
        out.fill_rect(b, palette::WIN11_START_BG);
        out.line(b.left, b.top, b.right, b.top, palette::WIN11_BORDER, 1);
        out.line(b.left, b.bottom, b.right, b.bottom, palette::WIN11_BORDER, 1);

        // Top search bar
        let search_rect = Rect::new(b.left + 28, b.top + 24, b.right - 28, b.top + 56);
        out.draw_theme_background(
            ThemeClass::SearchBox,
            ThemePart::SearchEdit,
            ThemeState::Normal,
            search_rect,
        );
        out.draw_theme_text(
            ThemeClass::SearchBox,
            ThemePart::SearchEdit,
            ThemeState::Normal,
            &state.search_placeholder,
            search_rect.inset(12, 4),
            text_flags::DT_LEFT | text_flags::DT_VCENTER | text_flags::DT_SINGLELINE,
        );

        // Pinned icon grid
        let grid_rect = Rect::new(b.left + 28, search_rect.bottom + 18, b.right - 28, b.bottom - 64);
        out.draw_theme_background(
            ThemeClass::StartPanel,
            ThemePart::ProgList,
            ThemeState::Default,
            grid_rect,
        );
        let mut col = 0;
        let mut row = 0;
        for entry in state.pinned_programs.iter().chain(state.mru_programs.iter()) {
            let cx = grid_rect.left + col * 92;
            let cy = grid_rect.top + row * 78;
            out.draw_icon_ex(&entry.icon_id, Rect::from_xywh(cx + 28, cy + 8, 32, 32), 32);
            out.ext_text_out(
                cx + 6,
                cy + 46,
                &entry.label,
                palette::COLOR_WINDOWTEXT,
                None,
                false,
                Some(grid_rect),
            );
            col += 1;
            if col >= 6 {
                col = 0;
                row += 1;
            }
        }

        // Bottom footer (user + power)
        let footer_rect = Rect::new(b.left, b.bottom - 56, b.right, b.bottom);
        out.draw_theme_background(
            ThemeClass::StartPanel,
            ThemePart::Logoff,
            ThemeState::Default,
            footer_rect,
        );
        out.draw_icon_ex(
            &state.user_avatar_icon,
            Rect::from_xywh(footer_rect.left + 28, footer_rect.top + 12, 32, 32),
            32,
        );
        out.ext_text_out(
            footer_rect.left + 68,
            footer_rect.top + 20,
            &state.user_name,
            palette::COLOR_WINDOWTEXT,
            None,
            false,
            Some(footer_rect),
        );
        out.draw_theme_background(
            ThemeClass::StartPanel,
            ThemePart::LogoffButtons,
            ThemeState::Normal,
            Rect::from_xywh(footer_rect.right - 56, footer_rect.top + 12, 32, 32),
        );
    } else {
        // Windows 10 Acrylic Start Menu (left rail + All Apps list + Live Tiles grid)
        out.fill_rect(b, palette::WIN10_START_BG);
        let rail_w = 48;
        let list_w = 220;
        let list_rect = Rect::new(b.left + rail_w, b.top + 8, b.left + rail_w + list_w, b.bottom - 8);
        let tiles_rect = Rect::new(list_rect.right + 12, b.top + 12, b.right - 12, b.bottom - 12);

        // Rail power button at bottom-left
        out.draw_theme_background(
            ThemeClass::StartPanel,
            ThemePart::LogoffButtons,
            ThemeState::Normal,
            Rect::from_xywh(b.left + 8, b.bottom - 44, 32, 32),
        );

        // All Apps list
        out.draw_theme_background(
            ThemeClass::StartPanel,
            ThemePart::ProgList,
            ThemeState::Default,
            list_rect,
        );
        let mut py = list_rect.top + 8;
        for entry in state.mru_programs.iter() {
            out.draw_icon_ex(
                &entry.icon_id,
                Rect::from_xywh(list_rect.left + 8, py + 4, 24, 24),
                24,
            );
            out.ext_text_out(
                list_rect.left + 40,
                py + 8,
                &entry.label,
                palette::COLOR_CAPTIONTEXT,
                None,
                false,
                Some(list_rect),
            );
            py += 34;
        }

        // Live Tiles grid
        let mut tx = tiles_rect.left;
        let mut ty = tiles_rect.top;
        for entry in &state.pinned_programs {
            let tr = Rect::from_xywh(tx, ty, 100, 100);
            out.fill_rect(tr, palette::WIN10_TILE_BG);
            out.draw_icon_ex(&entry.icon_id, Rect::from_xywh(tr.left + 34, tr.top + 26, 32, 32), 32);
            out.ext_text_out(
                tr.left + 8,
                tr.bottom - 20,
                &entry.label,
                palette::COLOR_CAPTIONTEXT,
                None,
                false,
                Some(tr),
            );
            tx += 108;
            if tx + 100 > tiles_rect.right {
                tx = tiles_rect.left;
                ty += 108;
            }
        }
    }
}
