#![forbid(unsafe_code)]

//! Exact Windows Start Button, Marlett 0x34 submenu triangle, and multi-era
//! Start Menu geometry across Classic (95/98/Me/NT4/2000), XP Luna, Win 7 Aero,
//! Win 10, and Win 11.
//!
//! PORT-REF: explorer.exe:tray.cpp:CTray::_CreateStartButton
//! PORT-REF: explorer.exe:startmnu.cpp:StartMenuHost_Create
//! PORT-REF: explorer.exe:desktop2/sfthost.cpp:SFTBarHost::_CreateMarlett
//! PORT-REF: explorer.exe:desktop2/moreprog.cpp:CMorePrograms::_CreateMarlett

use alloc::vec::Vec;

use super::banner::{ClassicEdition, CLASSIC_BEVEL_WIDTH, SIDEBAR_WIDTH};
use super::{Rect, Rgba};

/// Marlett.ttf character code for the right-pointing cascading submenu triangle ('4').
pub const MARLETT_SUBMENU_GLYPH_CODE: u8 = 0x34;

/// Exact width of the Marlett 0x34 submenu triangle in pixels.
pub const MARLETT_ARROW_WIDTH: i32 = 4;

/// Exact height of the Marlett 0x34 submenu triangle in pixels.
pub const MARLETT_ARROW_HEIGHT: i32 = 7;

/// Distance from a menu row's right edge to the left edge of the Marlett 0x34 arrow.
pub const MARLETT_ARROW_RIGHT_INSET: i32 = 10;

/// Exact 4x7 pixel bitmap for Marlett.ttf glyph 0x34 ('4').
/// Bit 3 (0b1000) is the leftmost column; bit 0 (0b0001) is the tip on the right.
pub const MARLETT_ARROW_0X34: [u8; 7] = [
    0b1000,
    0b1100,
    0b1110,
    0b1111,
    0b1110,
    0b1100,
    0b1000,
];

/// Classic Start Menu top-level row height (large 32x32 icon rows).
pub const CLASSIC_TOP_ROW_HEIGHT: i32 = 32;

/// Classic Start Menu cascading submenu row height (small 16x16 icon rows).
pub const CLASSIC_SUBMENU_ROW_HEIGHT: i32 = 20;

/// Classic Start Menu horizontal separator row height.
pub const CLASSIC_SEPARATOR_HEIGHT: i32 = 9;

/// Default Classic Start Menu total width including 3px bevels and 21px banner.
pub const CLASSIC_DEFAULT_MENU_WIDTH: i32 = 196;

/// Classic Start button exact dimensions (`54x22` on a `28px` taskbar, `y = tb_y + 3`).
pub const CLASSIC_TASKBAR_HEIGHT: i32 = 28;
pub const CLASSIC_START_BTN_X: i32 = 2;
pub const CLASSIC_START_BTN_TOP_OFFSET: i32 = 3;
pub const CLASSIC_START_BTN_WIDTH: i32 = 54;
pub const CLASSIC_START_BTN_HEIGHT: i32 = 22;
pub const CLASSIC_START_FLAG_SIZE: i32 = 16;

/// Windows XP Luna Start button and 2-column Start Menu dimensions.
pub const XP_LUNA_TASKBAR_HEIGHT: i32 = 30;
pub const XP_LUNA_START_BTN_WIDTH: i32 = 97;
pub const XP_LUNA_START_BTN_HEIGHT: i32 = 30;
pub const XP_LUNA_START_FLAG_SIZE: i32 = 18;
pub const XP_LUNA_MENU_WIDTH: i32 = 380;
pub const XP_LUNA_HEADER_HEIGHT: i32 = 54;
pub const XP_LUNA_FOOTER_HEIGHT: i32 = 36;
pub const XP_LUNA_AVATAR_SIZE: i32 = 48;

/// Windows 7 Aero Superbar Start Orb and 2-column Start Menu dimensions.
pub const WIN7_SUPERBAR_HEIGHT: i32 = 40;
pub const WIN7_START_ORB_WIDTH: i32 = 54;
pub const WIN7_START_ORB_HEIGHT: i32 = 40;
pub const WIN7_START_ORB_TOP_OVERHANG: i32 = 7;
pub const WIN7_AERO_MENU_WIDTH: i32 = 405;
pub const WIN7_AERO_LEFT_COL_WIDTH: i32 = 250;
pub const WIN7_AERO_RIGHT_COL_WIDTH: i32 = 143;
pub const WIN7_AERO_FRAME_PADDING: i32 = 6;
pub const WIN7_AERO_AVATAR_SIZE: i32 = 56;
pub const WIN7_AERO_AVATAR_TOP_OVERHANG: i32 = 16;

/// Windows 10 taskbar and Start Menu dimensions.
pub const WIN10_TASKBAR_HEIGHT: i32 = 40;
pub const WIN10_START_BTN_WIDTH: i32 = 48;
pub const WIN10_START_BTN_HEIGHT: i32 = 40;
pub const WIN10_START_LOGO_SIZE: i32 = 16;
pub const WIN10_MENU_WIDTH: i32 = 640;
pub const WIN10_MENU_HEIGHT: i32 = 520;

/// Windows 11 taskbar and floating centered Start Menu dimensions.
pub const WIN11_TASKBAR_HEIGHT: i32 = 48;
pub const WIN11_START_BTN_SIZE: i32 = 40;
pub const WIN11_START_LOGO_SIZE: i32 = 24;
pub const WIN11_MENU_WIDTH: i32 = 640;
pub const WIN11_MENU_HEIGHT: i32 = 720;
pub const WIN11_MENU_BOTTOM_GAP: i32 = 12;
pub const WIN11_MENU_CORNER_RADIUS: i32 = 8;

/// Windows shell era for Start button and Start Menu layout computation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartEra {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXpLuna,
    Win7Aero,
    Win10,
    Win11,
}

impl StartEra {
    /// Returns the Classic banner edition if this era uses the Classic Start Menu.
    pub const fn classic_edition(self) -> Option<ClassicEdition> {
        match self {
            StartEra::Win95 => Some(ClassicEdition::Win95),
            StartEra::Win98 => Some(ClassicEdition::Win98),
            StartEra::WinMe => Some(ClassicEdition::WinMe),
            StartEra::WinNt4 => Some(ClassicEdition::WinNt4),
            StartEra::Win2000 => Some(ClassicEdition::Win2000),
            StartEra::WinXpLuna
            | StartEra::Win7Aero
            | StartEra::Win10
            | StartEra::Win11 => None,
        }
    }

    /// Returns the default taskbar height in pixels for this era.
    pub const fn taskbar_height(self) -> i32 {
        match self {
            StartEra::Win95
            | StartEra::Win98
            | StartEra::WinMe
            | StartEra::WinNt4
            | StartEra::Win2000 => CLASSIC_TASKBAR_HEIGHT,
            StartEra::WinXpLuna => XP_LUNA_TASKBAR_HEIGHT,
            StartEra::Win7Aero => WIN7_SUPERBAR_HEIGHT,
            StartEra::Win10 => WIN10_TASKBAR_HEIGHT,
            StartEra::Win11 => WIN11_TASKBAR_HEIGHT,
        }
    }
}

/// Exact Win32 `DT_VCENTER` integer vertical centering formula.
#[inline]
pub const fn vcenter_y(container_y: i32, container_h: i32, content_h: i32) -> i32 {
    container_y + (container_h - content_h) / 2
}

/// Returns the active pixel width of row `row_idx` (0..7) in `MARLETT_ARROW_0X34`.
#[inline]
pub const fn marlett_arrow_row_width(row_idx: usize) -> u32 {
    if row_idx >= MARLETT_ARROW_0X34.len() {
        return 0;
    }
    MARLETT_ARROW_0X34[row_idx].count_ones()
}

/// Computes the exact 4x7 destination rectangle for a Marlett 0x34 submenu triangle inside `row`.
#[inline]
pub const fn marlett_submenu_arrow_rect(row: Rect) -> Rect {
    Rect::new(
        row.right() - MARLETT_ARROW_RIGHT_INSET,
        vcenter_y(row.y, row.h, MARLETT_ARROW_HEIGHT),
        MARLETT_ARROW_WIDTH,
        MARLETT_ARROW_HEIGHT,
    )
}

/// Blits the exact 4x7 `Marlett.ttf` `0x34` submenu triangle into an RGBA8 framebuffer.
pub fn render_marlett_arrow_0x34_rgba32(
    buf: &mut [u8],
    stride_px: u32,
    buf_h: u32,
    row: Rect,
    color: Rgba,
) -> Rect {
    let arrow_rect = marlett_submenu_arrow_rect(row);
    for (dy, &bits) in MARLETT_ARROW_0X34.iter().enumerate() {
        let py = arrow_rect.y + dy as i32;
        if py < 0 || py >= buf_h as i32 {
            continue;
        }
        for dx in 0..MARLETT_ARROW_WIDTH {
            let mask = 1u8 << (3 - dx);
            if (bits & mask) == 0 {
                continue;
            }
            let px = arrow_rect.x + dx;
            if px < 0 || px >= stride_px as i32 {
                continue;
            }
            let idx = ((py as usize) * (stride_px as usize) + (px as usize)) * 4;
            if idx + 4 <= buf.len() {
                buf[idx] = color.r;
                buf[idx + 1] = color.g;
                buf[idx + 2] = color.b;
                buf[idx + 3] = color.a;
            }
        }
    }
    arrow_rect
}

/// Exact Start button layout including icon and `DT_VCENTER` text placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartButtonLayout {
    pub era: StartEra,
    pub button_rect: Rect,
    pub icon_rect: Rect,
    pub text_rect: Option<Rect>,
    pub label: &'static str,
    pub bold: bool,
    pub italic: bool,
    pub top_overhang_px: i32,
}

/// Computes the exact Start button geometry for `era` on a taskbar starting at `tb_y`.
///
/// `text_h` is the pixel height of the Start button label font (for example `11` or `13` px
/// in Classic MS Sans Serif / Tahoma, or `14` px in XP Luna Franklin Gothic Medium).
pub fn compute_start_button_layout(
    era: StartEra,
    tb_y: i32,
    viewport_w: i32,
    text_h: i32,
) -> StartButtonLayout {
    match era {
        StartEra::Win95
        | StartEra::Win98
        | StartEra::WinMe
        | StartEra::WinNt4
        | StartEra::Win2000 => {
            let btn_x = CLASSIC_START_BTN_X;
            let btn_y = tb_y + CLASSIC_START_BTN_TOP_OFFSET;
            let button_rect = Rect::new(
                btn_x,
                btn_y,
                CLASSIC_START_BTN_WIDTH,
                CLASSIC_START_BTN_HEIGHT,
            );
            let icon_rect = Rect::new(
                btn_x + 4,
                btn_y + 3,
                CLASSIC_START_FLAG_SIZE,
                CLASSIC_START_FLAG_SIZE,
            );
            let text_x = icon_rect.right() + 3;
            let text_w = (button_rect.right() - 4 - text_x).max(0);
            let text_y = vcenter_y(button_rect.y, button_rect.h, text_h);
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: Some(Rect::new(text_x, text_y, text_w, text_h)),
                label: "Start",
                bold: true,
                italic: false,
                top_overhang_px: 0,
            }
        }
        StartEra::WinXpLuna => {
            let button_rect = Rect::new(
                0,
                tb_y,
                XP_LUNA_START_BTN_WIDTH,
                XP_LUNA_START_BTN_HEIGHT,
            );
            let icon_rect = Rect::new(
                10,
                vcenter_y(button_rect.y, button_rect.h, XP_LUNA_START_FLAG_SIZE),
                XP_LUNA_START_FLAG_SIZE,
                XP_LUNA_START_FLAG_SIZE,
            );
            let text_x = icon_rect.right() + 5;
            let text_w = (button_rect.right() - 10 - text_x).max(0);
            let text_y = vcenter_y(button_rect.y, button_rect.h, text_h);
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: Some(Rect::new(text_x, text_y, text_w, text_h)),
                label: "start",
                bold: true,
                italic: true,
                top_overhang_px: 0,
            }
        }
        StartEra::Win7Aero => {
            let button_rect = Rect::new(
                0,
                tb_y,
                WIN7_START_ORB_WIDTH,
                WIN7_START_ORB_HEIGHT,
            );
            let orb_visual_h = WIN7_START_ORB_HEIGHT + WIN7_START_ORB_TOP_OVERHANG;
            let icon_rect = Rect::new(
                0,
                tb_y - WIN7_START_ORB_TOP_OVERHANG,
                WIN7_START_ORB_WIDTH,
                orb_visual_h,
            );
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: None,
                label: "",
                bold: false,
                italic: false,
                top_overhang_px: WIN7_START_ORB_TOP_OVERHANG,
            }
        }
        StartEra::Win10 => {
            let button_rect = Rect::new(
                0,
                tb_y,
                WIN10_START_BTN_WIDTH,
                WIN10_START_BTN_HEIGHT,
            );
            let icon_rect = Rect::new(
                (WIN10_START_BTN_WIDTH - WIN10_START_LOGO_SIZE) / 2,
                vcenter_y(button_rect.y, button_rect.h, WIN10_START_LOGO_SIZE),
                WIN10_START_LOGO_SIZE,
                WIN10_START_LOGO_SIZE,
            );
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: None,
                label: "",
                bold: false,
                italic: false,
                top_overhang_px: 0,
            }
        }
        StartEra::Win11 => {
            let btn_x = (viewport_w - WIN11_START_BTN_SIZE) / 2;
            let btn_y = vcenter_y(tb_y, WIN11_TASKBAR_HEIGHT, WIN11_START_BTN_SIZE);
            let button_rect = Rect::new(btn_x, btn_y, WIN11_START_BTN_SIZE, WIN11_START_BTN_SIZE);
            let icon_rect = Rect::new(
                btn_x + (WIN11_START_BTN_SIZE - WIN11_START_LOGO_SIZE) / 2,
                vcenter_y(button_rect.y, button_rect.h, WIN11_START_LOGO_SIZE),
                WIN11_START_LOGO_SIZE,
                WIN11_START_LOGO_SIZE,
            );
            StartButtonLayout {
                era,
                button_rect,
                icon_rect,
                text_rect: None,
                label: "",
                bold: false,
                italic: false,
                top_overhang_px: 0,
            }
        }
    }
}

/// Input descriptor for one row in a Start Menu or Classic cascading submenu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuItemSpec {
    pub label: &'static str,
    pub is_separator: bool,
    pub has_submenu: bool,
}

impl StartMenuItemSpec {
    pub const fn item(label: &'static str, has_submenu: bool) -> Self {
        Self {
            label,
            is_separator: false,
            has_submenu,
        }
    }

    pub const fn separator() -> Self {
        Self {
            label: "",
            is_separator: true,
            has_submenu: false,
        }
    }
}

/// Computed geometry for a single Start Menu or submenu row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartMenuRowLayout {
    pub index: usize,
    pub rect: Rect,
    pub icon_rect: Rect,
    pub text_rect: Rect,
    pub submenu_arrow: Option<Rect>,
    pub is_separator: bool,
    pub is_submenu_row: bool,
}

/// Complete Start Menu geometry across Classic, XP Luna, Win 7 Aero, Win 10, and Win 11.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuLayout {
    pub era: StartEra,
    pub menu_rect: Rect,
    pub bevel_width: i32,
    pub corner_radius_px: i32,
    pub banner_rect: Option<Rect>,
    pub header_rect: Option<Rect>,
    pub footer_rect: Option<Rect>,
    pub left_column_rect: Rect,
    pub right_column_rect: Option<Rect>,
    pub avatar_rect: Option<Rect>,
    pub avatar_overhang_px: i32,
    pub search_box_rect: Option<Rect>,
    pub shutdown_split_button_rect: Option<Rect>,
    pub shutdown_split_arrow_rect: Option<Rect>,
    pub rows: Vec<StartMenuRowLayout>,
}

/// Default Classic top-level Start Menu item list (Programs .. Shut Down...).
pub const CLASSIC_DEFAULT_ITEMS: [StartMenuItemSpec; 8] = [
    StartMenuItemSpec::item("Programs", true),
    StartMenuItemSpec::item("Documents", true),
    StartMenuItemSpec::item("Settings", true),
    StartMenuItemSpec::item("Find", true),
    StartMenuItemSpec::item("Help", false),
    StartMenuItemSpec::item("Run...", false),
    StartMenuItemSpec::separator(),
    StartMenuItemSpec::item("Shut Down...", false),
];

/// Computes the exact Classic Start Menu layout (with 21px left banner, 3px bevels, 32px rows,
/// and 4x7 Marlett 0x34 submenu triangles).
pub fn compute_classic_start_menu_layout(
    edition: ClassicEdition,
    tb_y: i32,
    items: &[StartMenuItemSpec],
    menu_width: i32,
) -> StartMenuLayout {
    let era = match edition {
        ClassicEdition::Win95 => StartEra::Win95,
        ClassicEdition::Win98 => StartEra::Win98,
        ClassicEdition::WinMe => StartEra::WinMe,
        ClassicEdition::WinNt4 => StartEra::WinNt4,
        ClassicEdition::Win2000 => StartEra::Win2000,
    };

    let content_h: i32 = items
        .iter()
        .map(|it| {
            if it.is_separator {
                CLASSIC_SEPARATOR_HEIGHT
            } else {
                CLASSIC_TOP_ROW_HEIGHT
            }
        })
        .sum();
    let total_h = content_h + CLASSIC_BEVEL_WIDTH * 2;
    let total_w = menu_width.max(CLASSIC_BEVEL_WIDTH * 2 + SIDEBAR_WIDTH as i32 + 120);
    let menu_x = 0;
    let menu_y = (tb_y - total_h).max(0);
    let menu_rect = Rect::new(menu_x, menu_y, total_w, total_h);

    let banner_rect = Rect::new(
        menu_x + CLASSIC_BEVEL_WIDTH,
        menu_y + CLASSIC_BEVEL_WIDTH,
        SIDEBAR_WIDTH as i32,
        content_h,
    );

    let left_col_x = banner_rect.right();
    let left_col_w = total_w - CLASSIC_BEVEL_WIDTH * 2 - SIDEBAR_WIDTH as i32;
    let left_column_rect = Rect::new(left_col_x, menu_y + CLASSIC_BEVEL_WIDTH, left_col_w, content_h);

    let mut rows = Vec::with_capacity(items.len());
    let mut cy = left_column_rect.y;
    for (index, item) in items.iter().enumerate() {
        let row_h = if item.is_separator {
            CLASSIC_SEPARATOR_HEIGHT
        } else {
            CLASSIC_TOP_ROW_HEIGHT
        };
        let row_rect = Rect::new(left_col_x, cy, left_col_w, row_h);
        let icon_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(row_rect.x + 6, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
        };
        let submenu_arrow = if !item.is_separator && item.has_submenu {
            Some(marlett_submenu_arrow_rect(row_rect))
        } else {
            None
        };
        let text_x = icon_rect.right() + 6;
        let text_right = submenu_arrow
            .map(|a| a.x - 4)
            .unwrap_or(row_rect.right() - 6);
        let text_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(
                text_x,
                vcenter_y(row_rect.y, row_rect.h, 13),
                (text_right - text_x).max(0),
                13,
            )
        };
        rows.push(StartMenuRowLayout {
            index,
            rect: row_rect,
            icon_rect,
            text_rect,
            submenu_arrow,
            is_separator: item.is_separator,
            is_submenu_row: false,
        });
        cy += row_h;
    }

    StartMenuLayout {
        era,
        menu_rect,
        bevel_width: CLASSIC_BEVEL_WIDTH,
        corner_radius_px: 0,
        banner_rect: Some(banner_rect),
        header_rect: None,
        footer_rect: None,
        left_column_rect,
        right_column_rect: None,
        avatar_rect: None,
        avatar_overhang_px: 0,
        search_box_rect: None,
        shutdown_split_button_rect: None,
        shutdown_split_arrow_rect: None,
        rows,
    }
}

/// Computes a Classic cascading submenu popup anchored beside `parent_row` (20px rows, no banner,
/// exact 4x7 Marlett 0x34 arrows on nested submenus).
pub fn compute_classic_submenu_layout(
    edition: ClassicEdition,
    parent_row: Rect,
    items: &[StartMenuItemSpec],
    submenu_width: i32,
) -> StartMenuLayout {
    let era = match edition {
        ClassicEdition::Win95 => StartEra::Win95,
        ClassicEdition::Win98 => StartEra::Win98,
        ClassicEdition::WinMe => StartEra::WinMe,
        ClassicEdition::WinNt4 => StartEra::WinNt4,
        ClassicEdition::Win2000 => StartEra::Win2000,
    };

    let content_h: i32 = items
        .iter()
        .map(|it| {
            if it.is_separator {
                CLASSIC_SEPARATOR_HEIGHT
            } else {
                CLASSIC_SUBMENU_ROW_HEIGHT
            }
        })
        .sum();
    let total_h = content_h + CLASSIC_BEVEL_WIDTH * 2;
    let total_w = submenu_width.max(120);
    let menu_x = parent_row.right() - CLASSIC_BEVEL_WIDTH;
    let menu_y = (parent_row.y - CLASSIC_BEVEL_WIDTH).max(0);
    let menu_rect = Rect::new(menu_x, menu_y, total_w, total_h);

    let inner_x = menu_x + CLASSIC_BEVEL_WIDTH;
    let inner_w = total_w - CLASSIC_BEVEL_WIDTH * 2;
    let left_column_rect = Rect::new(inner_x, menu_y + CLASSIC_BEVEL_WIDTH, inner_w, content_h);

    let mut rows = Vec::with_capacity(items.len());
    let mut cy = left_column_rect.y;
    for (index, item) in items.iter().enumerate() {
        let row_h = if item.is_separator {
            CLASSIC_SEPARATOR_HEIGHT
        } else {
            CLASSIC_SUBMENU_ROW_HEIGHT
        };
        let row_rect = Rect::new(inner_x, cy, inner_w, row_h);
        let icon_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 16), 16, 16)
        };
        let submenu_arrow = if !item.is_separator && item.has_submenu {
            Some(marlett_submenu_arrow_rect(row_rect))
        } else {
            None
        };
        let text_x = icon_rect.right() + 5;
        let text_right = submenu_arrow
            .map(|a| a.x - 4)
            .unwrap_or(row_rect.right() - 6);
        let text_rect = if item.is_separator {
            Rect::ZERO
        } else {
            Rect::new(
                text_x,
                vcenter_y(row_rect.y, row_rect.h, 12),
                (text_right - text_x).max(0),
                12,
            )
        };
        rows.push(StartMenuRowLayout {
            index,
            rect: row_rect,
            icon_rect,
            text_rect,
            submenu_arrow,
            is_separator: item.is_separator,
            is_submenu_row: true,
        });
        cy += row_h;
    }

    StartMenuLayout {
        era,
        menu_rect,
        bevel_width: CLASSIC_BEVEL_WIDTH,
        corner_radius_px: 0,
        banner_rect: None,
        header_rect: None,
        footer_rect: None,
        left_column_rect,
        right_column_rect: None,
        avatar_rect: None,
        avatar_overhang_px: 0,
        search_box_rect: None,
        shutdown_split_button_rect: None,
        shutdown_split_arrow_rect: None,
        rows,
    }
}

/// Computes the exact Start Menu geometry for any Windows era (`Win95` through `Win11`).
pub fn compute_start_menu_layout(
    era: StartEra,
    viewport_w: i32,
    tb_y: i32,
    items: &[StartMenuItemSpec],
) -> StartMenuLayout {
    if let Some(edition) = era.classic_edition() {
        return compute_classic_start_menu_layout(edition, tb_y, items, CLASSIC_DEFAULT_MENU_WIDTH);
    }

    match era {
        StartEra::WinXpLuna => {
            let body_h = 372;
            let total_h = XP_LUNA_HEADER_HEIGHT + body_h + XP_LUNA_FOOTER_HEIGHT;
            let menu_y = (tb_y - total_h).max(0);
            let menu_rect = Rect::new(0, menu_y, XP_LUNA_MENU_WIDTH, total_h);
            let header_rect = Rect::new(0, menu_y, XP_LUNA_MENU_WIDTH, XP_LUNA_HEADER_HEIGHT);
            let avatar_rect = Rect::new(
                8,
                vcenter_y(header_rect.y, header_rect.h, XP_LUNA_AVATAR_SIZE),
                XP_LUNA_AVATAR_SIZE,
                XP_LUNA_AVATAR_SIZE,
            );
            let left_col_w = XP_LUNA_MENU_WIDTH / 2;
            let right_col_w = XP_LUNA_MENU_WIDTH - left_col_w;
            let left_column_rect = Rect::new(0, header_rect.bottom(), left_col_w, body_h);
            let right_column_rect = Rect::new(left_col_w, header_rect.bottom(), right_col_w, body_h);
            let footer_rect = Rect::new(
                0,
                left_column_rect.bottom(),
                XP_LUNA_MENU_WIDTH,
                XP_LUNA_FOOTER_HEIGHT,
            );

            let mut rows = Vec::with_capacity(items.len());
            let mut cy = left_column_rect.y + 6;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 7 } else { 32 };
                let row_rect = Rect::new(left_column_rect.x + 4, cy, left_column_rect.w - 8, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let submenu_arrow = if !item.is_separator && item.has_submenu {
                    Some(marlett_submenu_arrow_rect(row_rect))
                } else {
                    None
                };
                let text_x = icon_rect.right() + 6;
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        vcenter_y(row_rect.y, row_rect.h, 13),
                        (row_rect.right() - text_x - 14).max(0),
                        13,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: 2,
                corner_radius_px: 6,
                banner_rect: None,
                header_rect: Some(header_rect),
                footer_rect: Some(footer_rect),
                left_column_rect,
                right_column_rect: Some(right_column_rect),
                avatar_rect: Some(avatar_rect),
                avatar_overhang_px: 0,
                search_box_rect: None,
                shutdown_split_button_rect: None,
                shutdown_split_arrow_rect: None,
                rows,
            }
        }
        StartEra::Win7Aero => {
            let total_h = 468;
            let menu_y = (tb_y - total_h).max(WIN7_AERO_AVATAR_TOP_OVERHANG);
            let menu_rect = Rect::new(0, menu_y, WIN7_AERO_MENU_WIDTH, total_h);
            let inner_top = menu_y + WIN7_AERO_FRAME_PADDING;
            let footer_h = 38;
            let body_h = total_h - WIN7_AERO_FRAME_PADDING * 2 - footer_h;

            let left_column_rect = Rect::new(
                WIN7_AERO_FRAME_PADDING,
                inner_top,
                WIN7_AERO_LEFT_COL_WIDTH,
                body_h,
            );
            let right_column_rect = Rect::new(
                left_column_rect.right(),
                inner_top,
                WIN7_AERO_RIGHT_COL_WIDTH,
                body_h,
            );

            // Top-right 56x56 user avatar overlaps the Start Menu top edge by 16px.
            let avatar_x = right_column_rect.x
                + (right_column_rect.w - WIN7_AERO_AVATAR_SIZE) / 2;
            let avatar_rect = Rect::new(
                avatar_x,
                menu_y - WIN7_AERO_AVATAR_TOP_OVERHANG,
                WIN7_AERO_AVATAR_SIZE,
                WIN7_AERO_AVATAR_SIZE,
            );

            let footer_rect = Rect::new(
                WIN7_AERO_FRAME_PADDING,
                left_column_rect.bottom(),
                WIN7_AERO_LEFT_COL_WIDTH + WIN7_AERO_RIGHT_COL_WIDTH,
                footer_h,
            );
            let search_box_rect = Rect::new(
                left_column_rect.x + 6,
                vcenter_y(footer_rect.y, footer_rect.h, 24),
                left_column_rect.w - 12,
                24,
            );
            let shutdown_split_button_rect = Rect::new(
                right_column_rect.x + 10,
                vcenter_y(footer_rect.y, footer_rect.h, 24),
                right_column_rect.w - 20,
                24,
            );
            let shutdown_split_arrow_rect = marlett_submenu_arrow_rect(shutdown_split_button_rect);

            let mut rows = Vec::with_capacity(items.len());
            let mut cy = left_column_rect.y + 6;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 7 } else { 32 };
                let row_rect = Rect::new(left_column_rect.x + 4, cy, left_column_rect.w - 8, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let submenu_arrow = if !item.is_separator && item.has_submenu {
                    Some(marlett_submenu_arrow_rect(row_rect))
                } else {
                    None
                };
                let text_x = icon_rect.right() + 6;
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        vcenter_y(row_rect.y, row_rect.h, 13),
                        (row_rect.right() - text_x - 14).max(0),
                        13,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: WIN7_AERO_FRAME_PADDING,
                corner_radius_px: 6,
                banner_rect: None,
                header_rect: None,
                footer_rect: Some(footer_rect),
                left_column_rect,
                right_column_rect: Some(right_column_rect),
                avatar_rect: Some(avatar_rect),
                avatar_overhang_px: WIN7_AERO_AVATAR_TOP_OVERHANG,
                search_box_rect: Some(search_box_rect),
                shutdown_split_button_rect: Some(shutdown_split_button_rect),
                shutdown_split_arrow_rect: Some(shutdown_split_arrow_rect),
                rows,
            }
        }
        StartEra::Win10 => {
            let total_h = WIN10_MENU_HEIGHT.min(tb_y);
            let menu_y = (tb_y - total_h).max(0);
            let menu_rect = Rect::new(0, menu_y, WIN10_MENU_WIDTH, total_h);
            let rail_w = 48;
            let app_list_w = 256;
            let tiles_w = WIN10_MENU_WIDTH - rail_w - app_list_w;
            let left_column_rect = Rect::new(rail_w, menu_y, app_list_w, total_h);
            let right_column_rect = Rect::new(rail_w + app_list_w, menu_y, tiles_w, total_h);

            let mut rows = Vec::with_capacity(items.len());
            let mut cy = menu_y + 12;
            for (index, item) in items.iter().enumerate() {
                let row_h = if item.is_separator { 8 } else { 36 };
                let row_rect = Rect::new(left_column_rect.x + 8, cy, left_column_rect.w - 16, row_h);
                let icon_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(row_rect.x + 4, vcenter_y(row_rect.y, row_rect.h, 24), 24, 24)
                };
                let text_x = icon_rect.right() + 10;
                let text_rect = if item.is_separator {
                    Rect::ZERO
                } else {
                    Rect::new(
                        text_x,
                        vcenter_y(row_rect.y, row_rect.h, 14),
                        (row_rect.right() - text_x - 8).max(0),
                        14,
                    )
                };
                rows.push(StartMenuRowLayout {
                    index,
                    rect: row_rect,
                    icon_rect,
                    text_rect,
                    submenu_arrow: None,
                    is_separator: item.is_separator,
                    is_submenu_row: false,
                });
                cy += row_h;
            }

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: 1,
                corner_radius_px: 0,
                banner_rect: None,
                header_rect: None,
                footer_rect: None,
                left_column_rect,
                right_column_rect: Some(right_column_rect),
                avatar_rect: None,
                avatar_overhang_px: 0,
                search_box_rect: None,
                shutdown_split_button_rect: None,
                shutdown_split_arrow_rect: None,
                rows,
            }
        }
        StartEra::Win11 => {
            let max_h = (tb_y - WIN11_MENU_BOTTOM_GAP).max(320);
            let total_h = WIN11_MENU_HEIGHT.min(max_h);
            let menu_w = WIN11_MENU_WIDTH.min(viewport_w.max(320));
            let menu_x = ((viewport_w - menu_w) / 2).max(0);
            let menu_y = (tb_y - WIN11_MENU_BOTTOM_GAP - total_h).max(0);
            let menu_rect = Rect::new(menu_x, menu_y, menu_w, total_h);

            let header_rect = Rect::new(menu_x + 32, menu_y + 24, menu_w - 64, 36);
            let footer_h = 64;
            let footer_rect = Rect::new(menu_x, menu_rect.bottom() - footer_h, menu_w, footer_h);
            let body_y = header_rect.bottom() + 16;
            let body_h = (footer_rect.y - body_y - 16).max(0);
            let left_column_rect = Rect::new(menu_x + 32, body_y, menu_w - 64, body_h);
            let avatar_rect = Rect::new(
                footer_rect.x + 32,
                vcenter_y(footer_rect.y, footer_rect.h, 32),
                32,
                32,
            );

            StartMenuLayout {
                era,
                menu_rect,
                bevel_width: 1,
                corner_radius_px: WIN11_MENU_CORNER_RADIUS,
                banner_rect: None,
                header_rect: Some(header_rect),
                footer_rect: Some(footer_rect),
                left_column_rect,
                right_column_rect: None,
                avatar_rect: Some(avatar_rect),
                avatar_overhang_px: 0,
                search_box_rect: Some(header_rect),
                shutdown_split_button_rect: None,
                shutdown_split_arrow_rect: None,
                rows: Vec::new(),
            }
        }
        StartEra::Win95
        | StartEra::Win98
        | StartEra::WinMe
        | StartEra::WinNt4
        | StartEra::Win2000 => unreachable!(),
    }
}
