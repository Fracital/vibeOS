// PORT-REF: calc.exe:calc.rc:IDD_STANDARD
// PORT-REF: calc.exe:resource.h:IDC_FIRSTCONTROL
// PORT-REF: calc.exe:scikeys.c:keys

//! Exact per-edition Windows Calculator visual, layout, and RGBA32 draw-call variants
//! across all 7 distinct Windows Calculator eras:
//! Win 3.1, Win 9x/2000, Win XP Luna, Win 7 Aero, Win 8.1 Metro, Win 10 UWP, and Win 11 Fluent.

use crate::ported::text_render::{draw_text_rgba32, has_host_text_renderer, measure_text_px, TextStyle};

use super::{Canvas, Rect, Rgba};

// Authentic NT 5.1 calc.exe control IDs (resource.h).
pub const IDC_SIGN: u16 = 80;
pub const IDC_CLEAR: u16 = 81;
pub const IDC_CENTR: u16 = 82;
pub const IDC_BACK: u16 = 83;
pub const IDC_PNT: u16 = 85;
pub const IDC_DIV: u16 = 90;
pub const IDC_MUL: u16 = 91;
pub const IDC_ADD: u16 = 92;
pub const IDC_SUB: u16 = 93;
pub const IDC_SQRT: u16 = 103;
pub const IDC_SQR: u16 = 104;
pub const IDC_REC: u16 = 107;
pub const IDC_PERCENT: u16 = 109;
pub const IDC_EQU: u16 = 112;
pub const IDC_MCLEAR: u16 = 113;
pub const IDC_RECALL: u16 = 114;
pub const IDC_STORE: u16 = 115;
pub const IDC_MPLUS: u16 = 116;
pub const IDC_0: u16 = 124;
pub const IDC_1: u16 = 125;
pub const IDC_2: u16 = 126;
pub const IDC_3: u16 = 127;
pub const IDC_4: u16 = 128;
pub const IDC_5: u16 = 129;
pub const IDC_6: u16 = 130;
pub const IDC_7: u16 = 131;
pub const IDC_8: u16 = 132;
pub const IDC_9: u16 = 133;
// Extended IDs introduced in Win 7 Aero (M-) and Win 10/11 UWP (Mv memory flyout, chrome, history).
pub const IDC_MMINUS: u16 = 142;
pub const IDC_MEMLIST: u16 = 143;
pub const IDC_HAMBURGER: u16 = 144;
pub const IDC_HISTORY_TOGGLE: u16 = 145;
pub const IDC_HISTORY_CLEAR: u16 = 146;

/// All 7 distinct Windows Calculator editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcEdition {
    Win31,
    Win9x2k,
    WinXpLuna,
    Win7Aero,
    Win81Metro,
    Win10Uwp,
    Win11Fluent,
}

impl CalcEdition {
    pub const ALL: [CalcEdition; 7] = [
        CalcEdition::Win31,
        CalcEdition::Win9x2k,
        CalcEdition::WinXpLuna,
        CalcEdition::Win7Aero,
        CalcEdition::Win81Metro,
        CalcEdition::Win10Uwp,
        CalcEdition::Win11Fluent,
    ];

    /// Authentic default client dimensions (width, height) in pixels.
    pub const fn default_client_size(self) -> (i32, i32) {
        match self {
            CalcEdition::Win31 => (256, 212),
            CalcEdition::Win9x2k => (260, 218),
            CalcEdition::WinXpLuna => (260, 218),
            CalcEdition::Win7Aero => (228, 308),
            CalcEdition::Win81Metro => (228, 308),
            CalcEdition::Win10Uwp => (320, 500),
            CalcEdition::Win11Fluent => (320, 500),
        }
    }

    pub const fn has_win32_menubar(self) -> bool {
        !matches!(self, CalcEdition::Win10Uwp | CalcEdition::Win11Fluent)
    }

    pub const fn has_expression_history(self) -> bool {
        matches!(
            self,
            CalcEdition::Win7Aero
                | CalcEdition::Win81Metro
                | CalcEdition::Win10Uwp
                | CalcEdition::Win11Fluent
        )
    }
}

/// Visual rendering style for a Calculator button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcButtonStyle {
    FlatBlackFrame,
    ClassicBevel3D,
    XpLunaRounded,
    AeroGlossy,
    MetroFlat,
    UwpFlatTile,
    FluentMicaCard,
}

/// Semantic role of a Calculator button.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcButtonRole {
    Digit,
    Operator,
    Equals,
    ClearBack,
    Memory,
    Function,
    MemoryBar,
}

/// Top chrome type: traditional Win32 menu bar vs modern UWP/WinUI header bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalcChromeKind {
    ClassicMenuBar,
    UwpHeaderBar,
}

/// Computed layout and styling for a single Calculator button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcButtonSpec {
    pub id: u16,
    pub label: &'static str,
    pub rect: Rect,
    pub role: CalcButtonRole,
    pub style: CalcButtonStyle,
    pub bg_top: Rgba,
    pub bg_bottom: Rgba,
    pub hover_bg: Rgba,
    pub hover_border: Rgba,
    pub border_color: Rgba,
    pub shadow_color: Option<Rgba>,
    pub text_color: Rgba,
    pub corner_radius: u8,
}

/// Computed display LCD / readout styling and geometry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcDisplayStyle {
    pub rect: Rect,
    pub history_rect: Option<Rect>,
    pub memory_indicator_rect: Option<Rect>,
    pub bg_top: Rgba,
    pub bg_bottom: Rgba,
    pub border_color: Rgba,
    pub sunken_3d: bool,
    pub text_color: Rgba,
    pub history_text_color: Rgba,
    pub font_name: &'static str,
    pub result_font_px: u16,
    pub history_font_px: u16,
}

/// Top menu bar or UWP navigation header specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcChromeSpec {
    pub kind: CalcChromeKind,
    pub bar_rect: Rect,
    pub menu_items: &'static [&'static str],
    pub hamburger_rect: Option<Rect>,
    pub mode_title_rect: Option<Rect>,
    pub history_btn_rect: Option<Rect>,
    pub bar_bg: Rgba,
    pub bar_text: Rgba,
}

/// Complete computed Calculator layout for a given edition and client rectangle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcLayout {
    pub edition: CalcEdition,
    pub client_rect: Rect,
    pub window_bg: Rgba,
    pub font_family: &'static str,
    pub chrome: CalcChromeSpec,
    pub display: CalcDisplayStyle,
    pub buttons: Vec<CalcButtonSpec>,
}

impl CalcLayout {
    /// Returns the button at client point `(x, y)`, if any.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<&CalcButtonSpec> {
        self.buttons.iter().find(|b| b.rect.contains_point(x, y))
    }

    /// Returns the chrome header button control ID (`IDC_HAMBURGER` or `IDC_HISTORY_TOGGLE`)
    /// at client point `(x, y)`, if any.
    pub fn hit_test_chrome(&self, x: i32, y: i32) -> Option<u16> {
        if let Some(hr) = self.chrome.hamburger_rect {
            if hr.contains_point(x, y) {
                return Some(IDC_HAMBURGER);
            }
        }
        if let Some(hist) = self.chrome.history_btn_rect {
            if hist.contains_point(x, y) {
                return Some(IDC_HISTORY_TOGGLE);
            }
        }
        None
    }

    /// Returns the button with the given command ID, if present.
    pub fn button_by_id(&self, id: u16) -> Option<&CalcButtonSpec> {
        self.buttons.iter().find(|b| b.id == id)
    }
}

/// Computes exact per-edition Calculator layout, button rects, colors, labels,
/// command IDs, display rect, and history rect within `client_rect`.
pub fn compute_calc_layout(edition: CalcEdition, client_rect: Rect) -> CalcLayout {
    match edition {
        CalcEdition::Win31 => compute_classic_calc(edition, client_rect),
        CalcEdition::Win9x2k => compute_classic_calc(edition, client_rect),
        CalcEdition::WinXpLuna => compute_classic_calc(edition, client_rect),
        CalcEdition::Win7Aero => compute_win7_81_calc(edition, client_rect),
        CalcEdition::Win81Metro => compute_win7_81_calc(edition, client_rect),
        CalcEdition::Win10Uwp => compute_uwp_fluent_calc(edition, client_rect),
        CalcEdition::Win11Fluent => compute_uwp_fluent_calc(edition, client_rect),
    }
}

/// Classic NT 5.1 / Win 9x / Win 3.1 `IDD_STANDARD` (169x129 DLU) layout.
fn compute_classic_calc(edition: CalcEdition, client_rect: Rect) -> CalcLayout {
    let menu_h = (client_rect.h / 11).clamp(16, 22);
    let bar_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, menu_h);

    let (window_bg, font_family, menu_items, bar_bg, btn_style) = match edition {
        CalcEdition::Win31 => (
            Rgba::from_hex(0xC0C0C0),
            "System",
            &["Edit", "Help"][..],
            Rgba::from_hex(0xFFFFFF),
            CalcButtonStyle::FlatBlackFrame,
        ),
        CalcEdition::Win9x2k => (
            Rgba::from_hex(0xD4D0C8),
            "MS Sans Serif",
            &["Edit", "View", "Help"][..],
            Rgba::from_hex(0xD4D0C8),
            CalcButtonStyle::ClassicBevel3D,
        ),
        CalcEdition::WinXpLuna => (
            Rgba::from_hex(0xECE9D8),
            "Tahoma",
            &["Edit", "View", "Help"][..],
            Rgba::from_hex(0xECE9D8),
            CalcButtonStyle::XpLunaRounded,
        ),
        _ => unreachable!(),
    };

    let body_y = bar_rect.bottom();
    let body_h = (client_rect.h - menu_h).max(1);
    let body_w = client_rect.w.max(1);

    // Map authentic IDD_STANDARD 169x129 DLU coordinates into body rect with safe non-overlap.
    let sx = |dlu_x: i32| -> i32 { client_rect.x + (dlu_x * body_w) / 169 };
    let sy = |dlu_y: i32| -> i32 { body_y + (dlu_y * body_h) / 129 };
    let dlu_rect = |dx: i32, dy: i32, dw: i32, dh: i32| -> Rect {
        let x0 = sx(dx);
        let y0 = sy(dy);
        let x1 = sx(dx + dw).min(client_rect.right());
        let y1 = sy(dy + dh).min(client_rect.bottom());
        Rect::new(x0, y0, (x1 - x0).max(1), (y1 - y0).max(1))
    };

    let display_rect = dlu_rect(5, 3, 159, 15);
    let mem_ind_rect = dlu_rect(8, 24, 18, 16);

    let make_btn = |id: u16, label: &'static str, rect: Rect, role: CalcButtonRole| {
        let (bg_top, bg_bottom, hover_bg, hover_border, border_color, corner_radius) = match edition
        {
            CalcEdition::Win31 => (
                Rgba::from_hex(0xC0C0C0),
                Rgba::from_hex(0xC0C0C0),
                Rgba::from_hex(0xD0D0D0),
                Rgba::from_hex(0x000000),
                Rgba::from_hex(0x000000),
                0,
            ),
            CalcEdition::Win9x2k => (
                Rgba::from_hex(0xD4D0C8),
                Rgba::from_hex(0xD4D0C8),
                Rgba::from_hex(0xDFDCD6),
                Rgba::from_hex(0x808080),
                Rgba::from_hex(0x404040),
                0,
            ),
            CalcEdition::WinXpLuna => (
                Rgba::from_hex(0xF4F4F0),
                Rgba::from_hex(0xE6E6DE),
                Rgba::from_hex(0xFAFAF7),
                Rgba::from_hex(0xF3A22C),
                Rgba::from_hex(0x003C74),
                3,
            ),
            _ => unreachable!(),
        };

        let text_color = match role {
            CalcButtonRole::Digit | CalcButtonRole::Function => Rgba::from_hex(0x0000FF),
            CalcButtonRole::ClearBack => Rgba::from_hex(0x800000),
            CalcButtonRole::Operator | CalcButtonRole::Equals | CalcButtonRole::Memory => {
                Rgba::from_hex(0xFF0000)
            }
            CalcButtonRole::MemoryBar => Rgba::from_hex(0x000000),
        };

        CalcButtonSpec {
            id,
            label,
            rect,
            role,
            style: btn_style,
            bg_top,
            bg_bottom,
            hover_bg,
            hover_border,
            border_color,
            shadow_color: None,
            text_color,
            corner_radius,
        }
    };

    let back_label = if edition == CalcEdition::Win31 {
        "Back"
    } else {
        "Backspace"
    };
    let sqrt_label = if edition == CalcEdition::Win31 {
        "sqrt"
    } else {
        "sqt"
    };

    let mut buttons = Vec::with_capacity(27);
    // Wide Clear/Backspace row (DLU y=23, h=18)
    buttons.push(make_btn(
        IDC_BACK,
        back_label,
        dlu_rect(36, 23, 42, 18),
        CalcButtonRole::ClearBack,
    ));
    buttons.push(make_btn(
        IDC_CENTR,
        "CE",
        dlu_rect(80, 23, 41, 18),
        CalcButtonRole::ClearBack,
    ));
    buttons.push(make_btn(
        IDC_CLEAR,
        "C",
        dlu_rect(123, 23, 41, 18),
        CalcButtonRole::ClearBack,
    ));

    // Left Memory column (DLU x=5, w=24, h=18)
    let mem_rows = [
        (IDC_MCLEAR, "MC", 45),
        (IDC_RECALL, "MR", 65),
        (IDC_STORE, "MS", 85),
        (IDC_MPLUS, "M+", 105),
    ];
    for (id, label, dy) in mem_rows {
        buttons.push(make_btn(
            id,
            label,
            dlu_rect(5, dy, 24, 18),
            CalcButtonRole::Memory,
        ));
    }

    // 5 columns x 4 rows main keypad (DLU x = 36, 62, 88, 114, 140; y = 45, 65, 85, 105)
    let grid: [(u16, &'static str, i32, i32, CalcButtonRole); 20] = [
        (IDC_7, "7", 36, 45, CalcButtonRole::Digit),
        (IDC_8, "8", 62, 45, CalcButtonRole::Digit),
        (IDC_9, "9", 88, 45, CalcButtonRole::Digit),
        (IDC_DIV, "/", 114, 45, CalcButtonRole::Operator),
        (IDC_SQRT, sqrt_label, 140, 45, CalcButtonRole::Function),
        (IDC_4, "4", 36, 65, CalcButtonRole::Digit),
        (IDC_5, "5", 62, 65, CalcButtonRole::Digit),
        (IDC_6, "6", 88, 65, CalcButtonRole::Digit),
        (IDC_MUL, "*", 114, 65, CalcButtonRole::Operator),
        (IDC_PERCENT, "%", 140, 65, CalcButtonRole::Function),
        (IDC_1, "1", 36, 85, CalcButtonRole::Digit),
        (IDC_2, "2", 62, 85, CalcButtonRole::Digit),
        (IDC_3, "3", 88, 85, CalcButtonRole::Digit),
        (IDC_SUB, "-", 114, 85, CalcButtonRole::Operator),
        (IDC_REC, "1/x", 140, 85, CalcButtonRole::Function),
        (IDC_0, "0", 36, 105, CalcButtonRole::Digit),
        (IDC_SIGN, "+/-", 62, 105, CalcButtonRole::Digit),
        (IDC_PNT, ".", 88, 105, CalcButtonRole::Digit),
        (IDC_ADD, "+", 114, 105, CalcButtonRole::Operator),
        (IDC_EQU, "=", 140, 105, CalcButtonRole::Equals),
    ];
    for (id, label, dx, dy, role) in grid {
        buttons.push(make_btn(id, label, dlu_rect(dx, dy, 24, 18), role));
    }

    CalcLayout {
        edition,
        client_rect,
        window_bg,
        font_family,
        chrome: CalcChromeSpec {
            kind: CalcChromeKind::ClassicMenuBar,
            bar_rect,
            menu_items,
            hamburger_rect: None,
            mode_title_rect: None,
            history_btn_rect: None,
            bar_bg,
            bar_text: Rgba::from_hex(0x000000),
        },
        display: CalcDisplayStyle {
            rect: display_rect,
            history_rect: None,
            memory_indicator_rect: Some(mem_ind_rect),
            bg_top: Rgba::from_hex(0xFFFFFF),
            bg_bottom: Rgba::from_hex(0xFFFFFF),
            border_color: if edition == CalcEdition::Win31 {
                Rgba::from_hex(0x000000)
            } else if edition == CalcEdition::WinXpLuna {
                Rgba::from_hex(0x7F9DB9)
            } else {
                Rgba::from_hex(0x808080)
            },
            sunken_3d: edition == CalcEdition::Win9x2k,
            text_color: Rgba::from_hex(0x000000),
            history_text_color: Rgba::from_hex(0x000000),
            font_name: font_family,
            result_font_px: 13,
            history_font_px: 0,
        },
        buttons,
    }
}

/// Win 7 Aero and Win 8.1 Metro 5-column x 6-row layout (28 buttons: tall 2-row `=`, wide 2-col `0`).
fn compute_win7_81_calc(edition: CalcEdition, client_rect: Rect) -> CalcLayout {
    let is_aero = edition == CalcEdition::Win7Aero;
    let menu_h = (client_rect.h / 14).clamp(18, 22);
    let bar_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, menu_h);

    let pad = 10.min(client_rect.w / 18).max(4);
    let gap = 5.min(client_rect.w / 40).max(2);

    let inner_x = client_rect.x + pad;
    let inner_w = (client_rect.w - pad * 2).max(5);
    let disp_y = bar_rect.bottom() + pad;
    let disp_h = ((client_rect.h - menu_h) * 22 / 100).clamp(38, 62);
    let display_rect = Rect::new(inner_x, disp_y, inner_w, disp_h);
    let history_h = (disp_h * 38 / 100).max(12);
    let history_rect = Rect::new(
        display_rect.x + 4,
        display_rect.y + 3,
        (display_rect.w - 8).max(1),
        history_h,
    );

    let grid_y = display_rect.bottom() + pad;
    let grid_h = (client_rect.bottom() - pad - grid_y).max(6);

    let cols = 5;
    let rows = 6;

    // Distribute integer column/row bounds cleanly so zero pixels overlap and everything stays inside.
    let col_bounds = |c: i32, span: i32| -> (i32, i32) {
        let total_gaps = gap * (cols - 1);
        let usable = (inner_w - total_gaps).max(cols);
        let x0 = inner_x + (c * usable) / cols + c * gap;
        let x1 = inner_x + ((c + span) * usable) / cols + (c + span - 1) * gap;
        (x0, (x1 - x0).max(1))
    };
    let row_bounds = |r: i32, span: i32| -> (i32, i32) {
        let total_gaps = gap * (rows - 1);
        let usable = (grid_h - total_gaps).max(rows);
        let y0 = grid_y + (r * usable) / rows + r * gap;
        let y1 = grid_y + ((r + span) * usable) / rows + (r + span - 1) * gap;
        (y0, (y1 - y0).max(1))
    };

    let cell_rect = |c: i32, r: i32, cspan: i32, rspan: i32| -> Rect {
        let (x, w) = col_bounds(c, cspan);
        let (y, h) = row_bounds(r, rspan);
        Rect::new(x, y, w, h)
    };

    let make_btn = |id: u16, label: &'static str, rect: Rect, role: CalcButtonRole| {
        if is_aero {
            let (bg_top, bg_bottom) = match role {
                CalcButtonRole::Digit => (Rgba::from_hex(0xF7FAFD), Rgba::from_hex(0xE8F0F8)),
                CalcButtonRole::Memory => (Rgba::from_hex(0xD4E0ED), Rgba::from_hex(0xC5D4E6)),
                _ => (Rgba::from_hex(0xF0F6FC), Rgba::from_hex(0xDCE6F4)),
            };
            CalcButtonSpec {
                id,
                label,
                rect,
                role,
                style: CalcButtonStyle::AeroGlossy,
                bg_top,
                bg_bottom,
                hover_bg: Rgba::from_hex(0xFFE8A6),
                hover_border: Rgba::from_hex(0xFFDB00),
                border_color: Rgba::from_hex(0x8797AA),
                shadow_color: Some(Rgba::from_hex(0xB8C6D6)),
                text_color: Rgba::from_hex(0x1E395B),
                corner_radius: 2,
            }
        } else {
            let bg = match role {
                CalcButtonRole::Digit => Rgba::from_hex(0xF7F7F7),
                _ => Rgba::from_hex(0xE6E6E6),
            };
            CalcButtonSpec {
                id,
                label,
                rect,
                role,
                style: CalcButtonStyle::MetroFlat,
                bg_top: bg,
                bg_bottom: bg,
                hover_bg: Rgba::from_hex(0xD5E1F2),
                hover_border: Rgba::from_hex(0xA3BDE3),
                border_color: Rgba::from_hex(0xCCCCCC),
                shadow_color: None,
                text_color: Rgba::from_hex(0x1A1A1A),
                corner_radius: 0,
            }
        }
    };

    let mut buttons = Vec::with_capacity(28);
    // Row 0: MC MR MS M+ M-
    let r0 = [
        (IDC_MCLEAR, "MC"),
        (IDC_RECALL, "MR"),
        (IDC_STORE, "MS"),
        (IDC_MPLUS, "M+"),
        (IDC_MMINUS, "M-"),
    ];
    for (c, (id, label)) in r0.into_iter().enumerate() {
        buttons.push(make_btn(
            id,
            label,
            cell_rect(c as i32, 0, 1, 1),
            CalcButtonRole::Memory,
        ));
    }

    // Row 1: <- CE C +- sqrt
    let r1 = [
        (IDC_BACK, "←", CalcButtonRole::ClearBack),
        (IDC_CENTR, "CE", CalcButtonRole::ClearBack),
        (IDC_CLEAR, "C", CalcButtonRole::ClearBack),
        (IDC_SIGN, "±", CalcButtonRole::Function),
        (IDC_SQRT, "√", CalcButtonRole::Function),
    ];
    for (c, (id, label, role)) in r1.into_iter().enumerate() {
        buttons.push(make_btn(id, label, cell_rect(c as i32, 1, 1, 1), role));
    }

    // Row 2: 7 8 9 / %
    let r2 = [
        (IDC_7, "7", CalcButtonRole::Digit),
        (IDC_8, "8", CalcButtonRole::Digit),
        (IDC_9, "9", CalcButtonRole::Digit),
        (IDC_DIV, "/", CalcButtonRole::Operator),
        (IDC_PERCENT, "%", CalcButtonRole::Function),
    ];
    for (c, (id, label, role)) in r2.into_iter().enumerate() {
        buttons.push(make_btn(id, label, cell_rect(c as i32, 2, 1, 1), role));
    }

    // Row 3: 4 5 6 * 1/x
    let r3 = [
        (IDC_4, "4", CalcButtonRole::Digit),
        (IDC_5, "5", CalcButtonRole::Digit),
        (IDC_6, "6", CalcButtonRole::Digit),
        (IDC_MUL, "*", CalcButtonRole::Operator),
        (IDC_REC, "1/x", CalcButtonRole::Function),
    ];
    for (c, (id, label, role)) in r3.into_iter().enumerate() {
        buttons.push(make_btn(id, label, cell_rect(c as i32, 3, 1, 1), role));
    }

    // Row 4: 1 2 3 - and tall 2-row =
    buttons.push(make_btn(IDC_1, "1", cell_rect(0, 4, 1, 1), CalcButtonRole::Digit));
    buttons.push(make_btn(IDC_2, "2", cell_rect(1, 4, 1, 1), CalcButtonRole::Digit));
    buttons.push(make_btn(IDC_3, "3", cell_rect(2, 4, 1, 1), CalcButtonRole::Digit));
    buttons.push(make_btn(
        IDC_SUB,
        "-",
        cell_rect(3, 4, 1, 1),
        CalcButtonRole::Operator,
    ));
    buttons.push(make_btn(
        IDC_EQU,
        "=",
        cell_rect(4, 4, 1, 2),
        CalcButtonRole::Equals,
    ));

    // Row 5: wide 2-col 0, ., +
    buttons.push(make_btn(IDC_0, "0", cell_rect(0, 5, 2, 1), CalcButtonRole::Digit));
    buttons.push(make_btn(
        IDC_PNT,
        ".",
        cell_rect(2, 5, 1, 1),
        CalcButtonRole::Digit,
    ));
    buttons.push(make_btn(
        IDC_ADD,
        "+",
        cell_rect(3, 5, 1, 1),
        CalcButtonRole::Operator,
    ));

    let window_bg = if is_aero {
        Rgba::from_hex(0xD9E4F1)
    } else {
        Rgba::from_hex(0xF0F0F0)
    };

    CalcLayout {
        edition,
        client_rect,
        window_bg,
        font_family: "Segoe UI",
        chrome: CalcChromeSpec {
            kind: CalcChromeKind::ClassicMenuBar,
            bar_rect,
            menu_items: &["View", "Edit", "Help"],
            hamburger_rect: None,
            mode_title_rect: None,
            history_btn_rect: None,
            bar_bg: if is_aero {
                Rgba::from_hex(0xF5F6F7)
            } else {
                Rgba::from_hex(0xFFFFFF)
            },
            bar_text: Rgba::from_hex(0x000000),
        },
        display: CalcDisplayStyle {
            rect: display_rect,
            history_rect: Some(history_rect),
            memory_indicator_rect: None,
            bg_top: if is_aero {
                Rgba::from_hex(0xE5EFFB)
            } else {
                Rgba::from_hex(0xFFFFFF)
            },
            bg_bottom: Rgba::from_hex(0xFFFFFF),
            border_color: if is_aero {
                Rgba::from_hex(0x8E9CAD)
            } else {
                Rgba::from_hex(0xCCCCCC)
            },
            sunken_3d: false,
            text_color: Rgba::from_hex(0x000000),
            history_text_color: Rgba::from_hex(0x4E5C6E),
            font_name: "Segoe UI",
            result_font_px: 22,
            history_font_px: 11,
        },
        buttons,
    }
}

/// Win 10 UWP and Win 11 Fluent layout (no Win32 menubar, hamburger + Standard + History header,
/// 6-item memory bar + 4x6 keypad = 30 buttons).
fn compute_uwp_fluent_calc(edition: CalcEdition, client_rect: Rect) -> CalcLayout {
    let is_win11 = edition == CalcEdition::Win11Fluent;
    let pad = 4;
    let header_h = (client_rect.h * 9 / 100).clamp(32, 44);
    let bar_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, header_h);

    let icon_w = header_h.min(client_rect.w / 6).max(24);
    let hamburger_rect = Rect::new(bar_rect.x + pad, bar_rect.y + 2, icon_w, header_h - 4);
    let history_btn_rect = Rect::new(
        bar_rect.right() - pad - icon_w,
        bar_rect.y + 2,
        icon_w,
        header_h - 4,
    );
    let mode_title_rect = Rect::new(
        hamburger_rect.right() + 6,
        bar_rect.y + 2,
        (history_btn_rect.x - hamburger_rect.right() - 12).max(1),
        header_h - 4,
    );

    let disp_y = bar_rect.bottom();
    let disp_h = (client_rect.h * 21 / 100).clamp(56, 108);
    let display_rect = Rect::new(
        client_rect.x + pad,
        disp_y,
        (client_rect.w - pad * 2).max(1),
        disp_h,
    );
    let hist_h = (disp_h * 30 / 100).max(14);
    let history_rect = Rect::new(
        display_rect.x + 8,
        display_rect.y + 4,
        (display_rect.w - 16).max(1),
        hist_h,
    );

    let mem_y = display_rect.bottom() + 2;
    let mem_h = (client_rect.h * 7 / 100).clamp(24, 34);

    let grid_y = mem_y + mem_h + 4;
    let grid_h = (client_rect.bottom() - pad - grid_y).max(6);
    let inner_x = client_rect.x + pad;
    let inner_w = (client_rect.w - pad * 2).max(6);

    let gap = if is_win11 { 3 } else { 2 };
    let window_bg = if is_win11 {
        Rgba::from_hex(0xF3F3F3)
    } else {
        Rgba::from_hex(0xE6E6E6)
    };

    let mut buttons = Vec::with_capacity(30);

    // 6-button memory strip: MC MR M+ M- MS Mv
    let mem_items = [
        (IDC_MCLEAR, "MC"),
        (IDC_RECALL, "MR"),
        (IDC_MPLUS, "M+"),
        (IDC_MMINUS, "M-"),
        (IDC_STORE, "MS"),
        (IDC_MEMLIST, "Mv"),
    ];
    let mem_cols = 6;
    let mem_usable = (inner_w - gap * (mem_cols - 1)).max(mem_cols);
    for (i, (id, label)) in mem_items.into_iter().enumerate() {
        let c = i as i32;
        let x0 = inner_x + (c * mem_usable) / mem_cols + c * gap;
        let x1 = inner_x + ((c + 1) * mem_usable) / mem_cols + c * gap;
        buttons.push(CalcButtonSpec {
            id,
            label,
            rect: Rect::new(x0, mem_y, (x1 - x0).max(1), mem_h),
            role: CalcButtonRole::MemoryBar,
            style: if is_win11 {
                CalcButtonStyle::FluentMicaCard
            } else {
                CalcButtonStyle::UwpFlatTile
            },
            bg_top: window_bg,
            bg_bottom: window_bg,
            hover_bg: if is_win11 {
                Rgba::from_hex(0xEAEAEA)
            } else {
                Rgba::from_hex(0xD8D8D8)
            },
            hover_border: window_bg,
            border_color: window_bg,
            shadow_color: None,
            text_color: Rgba::from_hex(0x1A1A1A),
            corner_radius: if is_win11 { 4 } else { 0 },
        });
    }

    // 4-column x 6-row keypad
    let cols = 4;
    let rows = 6;
    let usable_w = (inner_w - gap * (cols - 1)).max(cols);
    let usable_h = (grid_h - gap * (rows - 1)).max(rows);

    let cell_rect = |c: i32, r: i32| -> Rect {
        let x0 = inner_x + (c * usable_w) / cols + c * gap;
        let x1 = inner_x + ((c + 1) * usable_w) / cols + c * gap;
        let y0 = grid_y + (r * usable_h) / rows + r * gap;
        let y1 = grid_y + ((r + 1) * usable_h) / rows + r * gap;
        Rect::new(x0, y0, (x1 - x0).max(1), (y1 - y0).max(1))
    };

    let keypad: [(u16, &'static str, CalcButtonRole); 24] = [
        (IDC_PERCENT, "%", CalcButtonRole::Function),
        (IDC_CENTR, "CE", CalcButtonRole::ClearBack),
        (IDC_CLEAR, "C", CalcButtonRole::ClearBack),
        (IDC_BACK, "⌫", CalcButtonRole::ClearBack),
        (IDC_REC, "1/x", CalcButtonRole::Function),
        (IDC_SQR, "x²", CalcButtonRole::Function),
        (IDC_SQRT, "²√x", CalcButtonRole::Function),
        (IDC_DIV, "÷", CalcButtonRole::Operator),
        (IDC_7, "7", CalcButtonRole::Digit),
        (IDC_8, "8", CalcButtonRole::Digit),
        (IDC_9, "9", CalcButtonRole::Digit),
        (IDC_MUL, "×", CalcButtonRole::Operator),
        (IDC_4, "4", CalcButtonRole::Digit),
        (IDC_5, "5", CalcButtonRole::Digit),
        (IDC_6, "6", CalcButtonRole::Digit),
        (IDC_SUB, "−", CalcButtonRole::Operator),
        (IDC_1, "1", CalcButtonRole::Digit),
        (IDC_2, "2", CalcButtonRole::Digit),
        (IDC_3, "3", CalcButtonRole::Digit),
        (IDC_ADD, "+", CalcButtonRole::Operator),
        (IDC_SIGN, "+/-", CalcButtonRole::Digit),
        (IDC_0, "0", CalcButtonRole::Digit),
        (IDC_PNT, ".", CalcButtonRole::Digit),
        (IDC_EQU, "=", CalcButtonRole::Equals),
    ];

    for (idx, (id, label, role)) in keypad.into_iter().enumerate() {
        let r = (idx / 4) as i32;
        let c = (idx % 4) as i32;
        let rect = cell_rect(c, r);

        let spec = if is_win11 {
            let (bg, hover, border, shadow, fg) = match role {
                CalcButtonRole::Digit => (
                    Rgba::from_hex(0xFFFFFF),
                    Rgba::from_hex(0xFCFCFC),
                    Rgba::from_hex(0xE5E5E5),
                    Some(Rgba::from_hex(0xE0E0E0)),
                    Rgba::from_hex(0x1A1A1A),
                ),
                CalcButtonRole::Equals => (
                    Rgba::from_hex(0x0067C0),
                    Rgba::from_hex(0x1975C5),
                    Rgba::from_hex(0x005A9E),
                    Some(Rgba::from_hex(0x004B87)),
                    Rgba::from_hex(0xFFFFFF),
                ),
                _ => (
                    Rgba::from_hex(0xF9F9F9),
                    Rgba::from_hex(0xF3F3F3),
                    Rgba::from_hex(0xE5E5E5),
                    Some(Rgba::from_hex(0xE0E0E0)),
                    Rgba::from_hex(0x1A1A1A),
                ),
            };
            CalcButtonSpec {
                id,
                label,
                rect,
                role,
                style: CalcButtonStyle::FluentMicaCard,
                bg_top: bg,
                bg_bottom: bg,
                hover_bg: hover,
                hover_border: border,
                border_color: border,
                shadow_color: shadow,
                text_color: fg,
                corner_radius: 4,
            }
        } else {
            let (bg, hover, fg) = match role {
                CalcButtonRole::Digit => (
                    Rgba::from_hex(0xFFFFFF),
                    Rgba::from_hex(0xD1D1D1),
                    Rgba::from_hex(0x000000),
                ),
                CalcButtonRole::Equals => (
                    Rgba::from_hex(0x8AB6D9),
                    Rgba::from_hex(0x0078D7),
                    Rgba::from_hex(0x000000),
                ),
                _ => (
                    Rgba::from_hex(0xF0F0F0),
                    Rgba::from_hex(0xD1D1D1),
                    Rgba::from_hex(0x000000),
                ),
            };
            CalcButtonSpec {
                id,
                label,
                rect,
                role,
                style: CalcButtonStyle::UwpFlatTile,
                bg_top: bg,
                bg_bottom: bg,
                hover_bg: hover,
                hover_border: Rgba::from_hex(0xCCCCCC),
                border_color: window_bg,
                shadow_color: None,
                text_color: fg,
                corner_radius: 0,
            }
        };
        buttons.push(spec);
    }

    CalcLayout {
        edition,
        client_rect,
        window_bg,
        font_family: if is_win11 {
            "Segoe UI Variable"
        } else {
            "Segoe UI"
        },
        chrome: CalcChromeSpec {
            kind: CalcChromeKind::UwpHeaderBar,
            bar_rect,
            menu_items: &[],
            hamburger_rect: Some(hamburger_rect),
            mode_title_rect: Some(mode_title_rect),
            history_btn_rect: Some(history_btn_rect),
            bar_bg: window_bg,
            bar_text: Rgba::from_hex(0x1A1A1A),
        },
        display: CalcDisplayStyle {
            rect: display_rect,
            history_rect: Some(history_rect),
            memory_indicator_rect: None,
            bg_top: window_bg,
            bg_bottom: window_bg,
            border_color: window_bg,
            sunken_3d: false,
            text_color: Rgba::from_hex(0x000000),
            history_text_color: Rgba::from_hex(0x5A5A5A),
            font_name: if is_win11 {
                "Segoe UI Variable Display"
            } else {
                "Segoe UI Semibold"
            },
            result_font_px: 46,
            history_font_px: 14,
        },
        buttons,
    }
}

#[inline]
fn text_line_h(style: TextStyle) -> i32 {
    if has_host_text_renderer() {
        (style.size_px.round() as i32).max(9)
    } else {
        let s = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * s
    }
}

#[inline]
fn rgba_arr(c: Rgba) -> [u8; 4] {
    [c.r, c.g, c.b, c.a]
}

#[inline]
fn blend_pixel_aa(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    x: i32,
    y: i32,
    rgba: [u8; 4],
    cov: f32,
) {
    if x < 0 || y < 0 || x >= width || y >= height || cov <= 0.001 {
        return;
    }
    let a = ((rgba[3] as f32 / 255.0) * cov.clamp(0.0, 1.0)).clamp(0.0, 1.0);
    let inv = 1.0 - a;
    let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
    if idx + 3 >= pixels.len() {
        return;
    }
    pixels[idx] = (rgba[0] as f32 * a + pixels[idx] as f32 * inv).round() as u8;
    pixels[idx + 1] = (rgba[1] as f32 * a + pixels[idx + 1] as f32 * inv).round() as u8;
    pixels[idx + 2] = (rgba[2] as f32 * a + pixels[idx + 2] as f32 * inv).round() as u8;
    pixels[idx + 3] = 0xFF;
}

/// Signed-distance antialiased capsule segment stroke (crisp subpixel edges).
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_aa_line(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    thickness: f32,
    rgba: [u8; 4],
) {
    let half_t = (thickness * 0.5).max(0.45);
    let pad = half_t + 1.5;
    let min_x = (x0.min(x1) - pad).floor() as i32;
    let max_x = (x0.max(x1) + pad).ceil() as i32;
    let min_y = (y0.min(y1) - pad).floor() as i32;
    let max_y = (y0.max(y1) + pad).ceil() as i32;
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len_sq = dx * dx + dy * dy;

    for py in min_y..=max_y {
        let fy = py as f32 + 0.5;
        for px in min_x..=max_x {
            let fx = px as f32 + 0.5;
            let t = if len_sq > 1e-6 {
                (((fx - x0) * dx + (fy - y0) * dy) / len_sq).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let cx = x0 + t * dx;
            let cy = y0 + t * dy;
            let dist = ((fx - cx) * (fx - cx) + (fy - cy) * (fy - cy)).sqrt();
            let cov = (half_t + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_aa(pixels, width, height, px, py, rgba, cov);
            }
        }
    }
}

/// Signed-distance antialiased circular arc stroke (angles in degrees, 0 = right, 90 = down).
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_aa_arc(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    cx: f32,
    cy: f32,
    radius: f32,
    thickness: f32,
    start_deg: f32,
    sweep_deg: f32,
    rgba: [u8; 4],
) {
    let half_t = (thickness * 0.5).max(0.45);
    let pad = radius + half_t + 1.5;
    let min_x = (cx - pad).floor() as i32;
    let max_x = (cx + pad).ceil() as i32;
    let min_y = (cy - pad).floor() as i32;
    let max_y = (cy + pad).ceil() as i32;

    let norm = |mut d: f32| -> f32 {
        while d < 0.0 {
            d += 360.0;
        }
        while d >= 360.0 {
            d -= 360.0;
        }
        d
    };
    let s_norm = norm(start_deg);

    for py in min_y..=max_y {
        let fy = py as f32 + 0.5;
        for px in min_x..=max_x {
            let fx = px as f32 + 0.5;
            let vx = fx - cx;
            let vy = fy - cy;
            let dist = (vx * vx + vy * vy).sqrt();
            let radial_dist = (dist - radius).abs();
            if radial_dist > half_t + 1.0 {
                continue;
            }
            let ang = norm(vy.atan2(vx).to_degrees());
            let rel = norm(ang - s_norm);
            let inside_sweep = rel <= sweep_deg;
            let cov = if inside_sweep {
                (half_t + 0.5 - radial_dist).clamp(0.0, 1.0)
            } else {
                0.0
            };
            if cov > 0.0 {
                blend_pixel_aa(pixels, width, height, px, py, rgba, cov);
            }
        }
    }
}

/// Signed-distance antialiased filled circle (used for division dots).
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_aa_disc(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    cx: f32,
    cy: f32,
    radius: f32,
    rgba: [u8; 4],
) {
    let pad = radius + 1.5;
    let min_x = (cx - pad).floor() as i32;
    let max_x = (cx + pad).ceil() as i32;
    let min_y = (cy - pad).floor() as i32;
    let max_y = (cy + pad).ceil() as i32;

    for py in min_y..=max_y {
        let fy = py as f32 + 0.5;
        for px in min_x..=max_x {
            let fx = px as f32 + 0.5;
            let dist = ((fx - cx) * (fx - cx) + (fy - cy) * (fy - cy)).sqrt();
            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            if cov > 0.0 {
                blend_pixel_aa(pixels, width, height, px, py, rgba, cov);
            }
        }
    }
}

/// Renders crisp, centered anti-aliased vector glyphs for non-ASCII Calculator button labels
/// that would otherwise fall back to `?` in the ASCII-only TrueType font atlas.
/// Returns `true` if `label` was rendered as a vector/composite glyph.
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_calc_vector_label_aa(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    rect: Rect,
    label: &str,
    fg: [u8; 4],
    style: TextStyle,
    pressed_shift: i32,
) -> bool {
    let stride_px = width as usize;
    let cx = rect.x as f32 + rect.w as f32 * 0.5 + pressed_shift as f32;
    let cy = rect.y as f32 + rect.h as f32 * 0.5 + pressed_shift as f32;
    let min_dim = rect.w.min(rect.h) as f32;
    let h = (min_dim * 0.21).clamp(4.0, 7.5);
    let t = (h * 0.22).clamp(1.15, 1.55);

    match label {
        "←" => {
            // Left-pointing Backspace arrow (Win 7 / Win 8.1).
            let x_tip = cx - h * 1.05;
            let x_tail = cx + h * 1.10;
            let x_wing = cx - h * 0.25;
            let dy_wing = h * 0.68;
            draw_aa_line(pixels, width, height, x_tip, cy, x_tail, cy, t, fg);
            draw_aa_line(pixels, width, height, x_tip, cy, x_wing, cy - dy_wing, t, fg);
            draw_aa_line(pixels, width, height, x_tip, cy, x_wing, cy + dy_wing, t, fg);
            true
        }
        "±" => {
            // Plus-Minus symbol (Win 7 / Win 8.1).
            let half_w = h * 0.68;
            let plus_cy = cy - h * 0.22;
            let plus_half_h = h * 0.64;
            let minus_y = cy + h * 0.80;
            draw_aa_line(pixels, width, height, cx - half_w, plus_cy, cx + half_w, plus_cy, t, fg);
            draw_aa_line(
                pixels,
                width,
                height,
                cx,
                plus_cy - plus_half_h,
                cx,
                plus_cy + plus_half_h,
                t,
                fg,
            );
            draw_aa_line(pixels, width, height, cx - half_w, minus_y, cx + half_w, minus_y, t, fg);
            true
        }
        "√" => {
            // Square root radical (Win 7 / Win 8.1).
            let x0 = cx - h * 0.95;
            let y0 = cy + h * 0.14;
            let x1 = cx - h * 0.62;
            let y1 = cy + h * 0.02;
            let x2 = cx - h * 0.22;
            let y2 = cy + h * 0.82;
            let x3 = cx + h * 0.28;
            let y3 = cy - h * 0.82;
            let x4 = cx + h * 0.98;
            draw_aa_line(pixels, width, height, x0, y0, x1, y1, t, fg);
            draw_aa_line(pixels, width, height, x1, y1, x2, y2, t, fg);
            draw_aa_line(pixels, width, height, x2, y2, x3, y3, t, fg);
            draw_aa_line(pixels, width, height, x3, y3, x4, y3, t, fg);
            true
        }
        "⌫" => {
            // Backspace keycap outline with centered X (Win 10 / Win 11).
            let st = (t * 0.88).max(1.1);
            let x_tip = cx - h * 1.25;
            let x_left = cx - h * 0.55;
            let x_right = cx + h * 1.15;
            let y_top = cy - h * 0.72;
            let y_bot = cy + h * 0.72;
            draw_aa_line(pixels, width, height, x_tip, cy, x_left, y_top, st, fg);
            draw_aa_line(pixels, width, height, x_left, y_top, x_right, y_top, st, fg);
            draw_aa_line(pixels, width, height, x_right, y_top, x_right, y_bot, st, fg);
            draw_aa_line(pixels, width, height, x_right, y_bot, x_left, y_bot, st, fg);
            draw_aa_line(pixels, width, height, x_left, y_bot, x_tip, cy, st, fg);
            let x_cx = cx + h * 0.28;
            let xr = h * 0.34;
            draw_aa_line(pixels, width, height, x_cx - xr, cy - xr, x_cx + xr, cy + xr, st, fg);
            draw_aa_line(pixels, width, height, x_cx - xr, cy + xr, x_cx + xr, cy - xr, st, fg);
            true
        }
        "÷" => {
            // Division sign: horizontal bar with top and bottom AA discs (Win 10 / Win 11).
            let half_w = h * 0.85;
            let dot_dy = h * 0.58;
            let dot_r = (t * 0.72).max(1.1);
            draw_aa_line(pixels, width, height, cx - half_w, cy, cx + half_w, cy, t, fg);
            draw_aa_disc(pixels, width, height, cx, cy - dot_dy, dot_r, fg);
            draw_aa_disc(pixels, width, height, cx, cy + dot_dy, dot_r, fg);
            true
        }
        "×" => {
            // Multiplication sign (Win 10 / Win 11).
            let d = h * 0.65;
            draw_aa_line(pixels, width, height, cx - d, cy - d, cx + d, cy + d, t, fg);
            draw_aa_line(pixels, width, height, cx - d, cy + d, cx + d, cy - d, t, fg);
            true
        }
        "−" => {
            // Mathematical minus sign (Win 10 / Win 11).
            let half_w = h * 0.78;
            draw_aa_line(pixels, width, height, cx - half_w, cy, cx + half_w, cy, t, fg);
            true
        }
        "x²" => {
            // x-squared rendered with ASCII 'x' and superscript '2'.
            let sup_style = TextStyle::regular((style.size_px * 0.68).max(8.5));
            let w_x = measure_text_px("x", style);
            let w_2 = measure_text_px("2", sup_style);
            let lh = text_line_h(style);
            let total_w = w_x + w_2;
            let x0 = rect.x + (rect.w - total_w).max(0) / 2 + pressed_shift;
            let y_x = rect.y + (rect.h - lh).max(0) / 2 + pressed_shift + 1;
            let y_2 = (y_x - (lh as f32 * 0.28).round() as i32).max(rect.y + 1);
            draw_text_rgba32(pixels, stride_px, x0, y_x, "x", fg, style, rect.right() - 1);
            draw_text_rgba32(
                pixels,
                stride_px,
                x0 + w_x,
                y_2,
                "2",
                fg,
                sup_style,
                rect.right() - 1,
            );
            true
        }
        "²√x" => {
            // Square root of x: superscript ASCII '2' + AA radical + ASCII 'x' under overbar.
            let sup_style = TextStyle::regular((style.size_px * 0.64).max(8.0));
            let w_2 = measure_text_px("2", sup_style);
            let w_x = measure_text_px("x", style);
            let lh = text_line_h(style);
            let rad_lead = (h * 0.95).max(5.0);
            let total_w = w_2 as f32 + rad_lead + w_x as f32 + 2.0;
            let x0 = cx - total_w * 0.5;
            let y_2 = (cy - h * 1.05).round() as i32;
            draw_text_rgba32(
                pixels,
                stride_px,
                x0.round() as i32,
                y_2.max(rect.y + 1),
                "2",
                fg,
                sup_style,
                rect.right() - 1,
            );
            let rx = x0 + w_2 as f32 - 0.5;
            let r_st = (t * 0.85).max(1.1);
            let y_top = cy - h * 0.85;
            let y_bot = cy + h * 0.82;
            draw_aa_line(
                pixels,
                width,
                height,
                rx,
                cy + h * 0.14,
                rx + rad_lead * 0.36,
                y_bot,
                r_st,
                fg,
            );
            draw_aa_line(
                pixels,
                width,
                height,
                rx + rad_lead * 0.36,
                y_bot,
                rx + rad_lead,
                y_top,
                r_st,
                fg,
            );
            draw_aa_line(
                pixels,
                width,
                height,
                rx + rad_lead,
                y_top,
                rx + rad_lead + w_x as f32 + 2.5,
                y_top,
                r_st,
                fg,
            );
            let tx = (rx + rad_lead + 1.0).round() as i32;
            let ty = (cy - lh as f32 * 0.40).round() as i32;
            draw_text_rgba32(pixels, stride_px, tx, ty, "x", fg, style, rect.right() - 1);
            true
        }
        "¹/x" => {
            // Reciprocal: superscript ASCII '1' + AA diagonal slash + ASCII 'x'.
            let sup_style = TextStyle::regular((style.size_px * 0.68).max(8.5));
            let w_1 = measure_text_px("1", sup_style);
            let w_x = measure_text_px("x", style);
            let lh = text_line_h(style);
            let slash_w = (h * 0.70).max(4.0);
            let total_w = w_1 as f32 + slash_w + w_x as f32;
            let x0 = cx - total_w * 0.5;
            let y_1 = (cy - h * 0.95).round() as i32;
            draw_text_rgba32(
                pixels,
                stride_px,
                x0.round() as i32,
                y_1.max(rect.y + 1),
                "1",
                fg,
                sup_style,
                rect.right() - 1,
            );
            let sx = x0 + w_1 as f32;
            draw_aa_line(
                pixels,
                width,
                height,
                sx + slash_w,
                cy - h * 0.75,
                sx,
                cy + h * 0.75,
                (t * 0.85).max(1.1),
                fg,
            );
            let tx = (sx + slash_w).round() as i32;
            let ty = (cy - lh as f32 * 0.35).round() as i32;
            draw_text_rgba32(pixels, stride_px, tx, ty, "x", fg, style, rect.right() - 1);
            true
        }
        _ => false,
    }
}

/// Draws a crisp antialiased 3-bar hamburger navigation icon centered in `rect`.
pub(crate) fn draw_hamburger_icon_aa(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    rect: Rect,
    color: [u8; 4],
) {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let half_w = ((rect.w as f32) * 0.28).clamp(5.0, 8.0);
    let gap = 4.2f32;
    for dy in [-gap, 0.0, gap] {
        draw_aa_line(
            pixels,
            width,
            height,
            cx - half_w,
            cy + dy,
            cx + half_w,
            cy + dy,
            1.45,
            color,
        );
    }
}

/// Draws a crisp antialiased History clock + counterclockwise arrow icon centered in `rect`.
pub(crate) fn draw_history_icon_aa(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    rect: Rect,
    color: [u8; 4],
) {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let r = ((rect.w.min(rect.h) as f32) * 0.27).clamp(5.0, 7.5);
    // 295-degree circular ring leaving an opening at upper-left for the counterclockwise arrow.
    draw_aa_arc(pixels, width, height, cx, cy, r, 1.4, -125.0, 300.0, color);
    // Counterclockwise arrowhead at upper-left tip (~-125 deg).
    let tip_angle = (-125.0f32).to_radians();
    let tip_x = cx + r * tip_angle.cos();
    let tip_y = cy + r * tip_angle.sin();
    draw_aa_line(pixels, width, height, tip_x, tip_y, tip_x + 3.4, tip_y - 0.5, 1.35, color);
    draw_aa_line(pixels, width, height, tip_x, tip_y, tip_x + 0.2, tip_y - 3.3, 1.35, color);
    // Clock hands: vertical minute hand + horizontal-down hour hand.
    draw_aa_line(pixels, width, height, cx, cy - r * 0.58, cx, cy, 1.35, color);
    draw_aa_line(pixels, width, height, cx, cy, cx + r * 0.48, cy + r * 0.22, 1.35, color);
}

/// Draws a crisp antialiased trash-can clear icon centered in `rect`.
pub(crate) fn draw_trash_icon_aa(
    pixels: &mut [u8],
    width: i32,
    height: i32,
    rect: Rect,
    color: [u8; 4],
) {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    // Lid + handle
    draw_aa_line(pixels, width, height, cx - 5.5, cy - 4.0, cx + 5.5, cy - 4.0, 1.3, color);
    draw_aa_line(pixels, width, height, cx - 2.0, cy - 6.0, cx + 2.0, cy - 6.0, 1.3, color);
    // Can body
    draw_aa_line(pixels, width, height, cx - 4.2, cy - 3.5, cx - 3.4, cy + 5.5, 1.25, color);
    draw_aa_line(pixels, width, height, cx + 4.2, cy - 3.5, cx + 3.4, cy + 5.5, 1.25, color);
    draw_aa_line(pixels, width, height, cx - 3.4, cy + 5.5, cx + 3.4, cy + 5.5, 1.25, color);
    // Vertical ribs
    draw_aa_line(pixels, width, height, cx - 1.4, cy - 1.5, cx - 1.2, cy + 3.8, 1.1, color);
    draw_aa_line(pixels, width, height, cx + 1.4, cy - 1.5, cx + 1.2, cy + 3.8, 1.1, color);
}

/// Renders a complete Calculator variant into an RGBA32 framebuffer (`width * height * 4`).
#[allow(clippy::too_many_arguments)]
pub fn render_calc_variant_rgba32(
    layout: &CalcLayout,
    display_text: &str,
    history_text: &str,
    hovered_id: Option<u16>,
    pressed_id: Option<u16>,
    memory_set: bool,
    pixels: &mut [u8],
    width: u32,
    height: u32,
) {
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || pixels.len() < expected {
        return;
    }

    let stride_px = width as usize;
    let iw = width as i32;
    let ih = height as i32;

    {
        let mut canvas = Canvas::new(pixels, iw, ih);

        // 1. Window client background.
        canvas.fill_rect(layout.client_rect, layout.window_bg);

        // 2. Top chrome background & dividers.
        canvas.fill_rect(layout.chrome.bar_rect, layout.chrome.bar_bg);
        match layout.chrome.kind {
            CalcChromeKind::ClassicMenuBar => {
                canvas.draw_hline(
                    layout.chrome.bar_rect.x,
                    layout.chrome.bar_rect.right() - 1,
                    layout.chrome.bar_rect.bottom() - 1,
                    Rgba::from_hex(0xA0A0A0),
                );
            }
            CalcChromeKind::UwpHeaderBar => {
                let pill_hover = Rgba::from_hex(0xE6E6E6);
                let pill_press = Rgba::from_hex(0xDADADA);
                if let Some(hr) = layout.chrome.hamburger_rect {
                    if pressed_id == Some(IDC_HAMBURGER) {
                        canvas.fill_rounded_rect(hr, 4, pill_press);
                    } else if hovered_id == Some(IDC_HAMBURGER) {
                        canvas.fill_rounded_rect(hr, 4, pill_hover);
                    }
                }
                if let Some(hist_r) = layout.chrome.history_btn_rect {
                    if pressed_id == Some(IDC_HISTORY_TOGGLE) {
                        canvas.fill_rounded_rect(hist_r, 4, pill_press);
                    } else if hovered_id == Some(IDC_HISTORY_TOGGLE) {
                        canvas.fill_rounded_rect(hist_r, 4, pill_hover);
                    }
                }
            }
        }

        // 3. Display readout chrome & memory indicator box.
        let disp = &layout.display;
        if disp.bg_top != disp.bg_bottom {
            canvas.fill_vertical_gradient(disp.rect, disp.bg_top, disp.bg_bottom);
        } else {
            canvas.fill_rect(disp.rect, disp.bg_top);
        }
        if disp.sunken_3d {
            canvas.draw_bevel_sunken(disp.rect);
        } else if disp.border_color != disp.bg_top {
            canvas.stroke_rect(disp.rect, disp.border_color);
        }
        if let Some(mem_r) = disp.memory_indicator_rect {
            canvas.fill_rect(mem_r, layout.window_bg);
            canvas.draw_bevel_sunken(mem_r);
        }

        // 4. Button shapes & borders.
        for btn in &layout.buttons {
            let mem_disabled = btn.role == CalcButtonRole::MemoryBar
                && !memory_set
                && matches!(btn.id, IDC_MCLEAR | IDC_RECALL | IDC_MEMLIST);
            let is_pressed = !mem_disabled && pressed_id == Some(btn.id);
            let is_hovered = !mem_disabled && hovered_id == Some(btn.id);

            let (top_c, bot_c) = if is_pressed {
                (
                    btn.bg_bottom.lerp(Rgba::from_hex(0x000000), 28),
                    btn.bg_bottom.lerp(Rgba::from_hex(0x000000), 16),
                )
            } else if is_hovered {
                (btn.hover_bg, btn.hover_bg.lerp(btn.bg_bottom, 64))
            } else {
                (btn.bg_top, btn.bg_bottom)
            };

            let border_c = if is_hovered {
                btn.hover_border
            } else {
                btn.border_color
            };

            match btn.style {
                CalcButtonStyle::FlatBlackFrame => {
                    canvas.fill_rect(btn.rect, top_c);
                    canvas.stroke_rect(btn.rect, border_c);
                }
                CalcButtonStyle::ClassicBevel3D => {
                    canvas.fill_rect(btn.rect, top_c);
                    if is_pressed {
                        canvas.draw_bevel_sunken(btn.rect);
                    } else {
                        canvas.draw_bevel_raised(btn.rect);
                    }
                }
                CalcButtonStyle::XpLunaRounded => {
                    canvas.fill_rounded_vertical_gradient(btn.rect, btn.corner_radius, top_c, bot_c);
                    canvas.stroke_rounded_rect(btn.rect, btn.corner_radius, border_c);
                    if is_hovered {
                        canvas.stroke_rounded_rect(btn.rect.inset(1, 1), 2, btn.hover_border);
                    }
                }
                CalcButtonStyle::AeroGlossy => {
                    canvas.fill_rounded_vertical_gradient(btn.rect, btn.corner_radius, top_c, bot_c);
                    let glass_h = (btn.rect.h / 2).max(1);
                    let glass_rect = Rect::new(
                        btn.rect.x + 1,
                        btn.rect.y + 1,
                        (btn.rect.w - 2).max(1),
                        glass_h,
                    );
                    canvas.fill_rect(glass_rect, Rgba::from_hex_alpha(0xFFFFFF, 72));
                    canvas.stroke_rounded_rect(btn.rect, btn.corner_radius, border_c);
                }
                CalcButtonStyle::MetroFlat => {
                    canvas.fill_rect(btn.rect, top_c);
                    canvas.stroke_rect(btn.rect, border_c);
                }
                CalcButtonStyle::UwpFlatTile => {
                    canvas.fill_rect(btn.rect, top_c);
                    if is_hovered {
                        canvas.stroke_rect(btn.rect, border_c);
                    }
                }
                CalcButtonStyle::FluentMicaCard => {
                    if let Some(shadow) = btn.shadow_color {
                        let sh_y = btn.rect.bottom() - 1;
                        canvas.draw_hline(
                            btn.rect.x + btn.corner_radius as i32,
                            btn.rect.right() - 1 - btn.corner_radius as i32,
                            sh_y,
                            shadow,
                        );
                    }
                    canvas.fill_rounded_rect(btn.rect, btn.corner_radius, top_c);
                    if border_c != top_c {
                        canvas.stroke_rounded_rect(btn.rect, btn.corner_radius, border_c);
                    }
                }
            }
            if btn.id == IDC_MEMLIST && memory_set {
                let accent = if layout.edition == CalcEdition::Win11Fluent {
                    Rgba::from_hex(0x0067C0)
                } else {
                    Rgba::from_hex(0x0078D7)
                };
                let ind_w = (btn.rect.w / 2).max(6);
                let ind_x = btn.rect.x + (btn.rect.w - ind_w) / 2;
                let ind_y = btn.rect.bottom() - 2;
                canvas.fill_rect(Rect::new(ind_x, ind_y, ind_w, 2), accent);
            }
        }
    }

    // 5. Crisp TrueType text & antialiased vector icons (replaces blocky 5x7 bitmap text/icons).
    let bar_fg = rgba_arr(layout.chrome.bar_text);
    match layout.chrome.kind {
        CalcChromeKind::ClassicMenuBar => {
            let style = TextStyle::regular(11.0);
            let lh = text_line_h(style);
            let mut cursor_x = layout.chrome.bar_rect.x + 8;
            let text_y = layout.chrome.bar_rect.y + (layout.chrome.bar_rect.h - lh).max(0) / 2;
            for item in layout.chrome.menu_items {
                let tw = measure_text_px(item, style);
                draw_text_rgba32(
                    pixels,
                    stride_px,
                    cursor_x,
                    text_y,
                    item,
                    bar_fg,
                    style,
                    layout.chrome.bar_rect.right() - 4,
                );
                cursor_x += tw + 14;
            }
        }
        CalcChromeKind::UwpHeaderBar => {
            if let Some(hr) = layout.chrome.hamburger_rect {
                draw_hamburger_icon_aa(pixels, iw, ih, hr, bar_fg);
            }
            if let Some(tr) = layout.chrome.mode_title_rect {
                let style = TextStyle::bold(17.0);
                let lh = text_line_h(style);
                let ty = tr.y + (tr.h - lh).max(0) / 2;
                draw_text_rgba32(pixels, stride_px, tr.x + 2, ty, "Standard", bar_fg, style, tr.right());
            }
            if let Some(hist_r) = layout.chrome.history_btn_rect {
                draw_history_icon_aa(pixels, iw, ih, hist_r, bar_fg);
            }
        }
    }

    // Display expression history + result digits.
    let disp = &layout.display;
    if let Some(hist_r) = disp.history_rect {
        if !history_text.is_empty() {
            let h_style = TextStyle::regular((disp.history_font_px as f32).clamp(10.0, 14.0));
            let tw = measure_text_px(history_text, h_style);
            let lh = text_line_h(h_style);
            let tx = (hist_r.right() - tw - 4).max(hist_r.x + 2);
            let ty = hist_r.y + (hist_r.h - lh).max(0) / 2;
            draw_text_rgba32(
                pixels,
                stride_px,
                tx,
                ty,
                history_text,
                rgba_arr(disp.history_text_color),
                h_style,
                hist_r.right() - 2,
            );
        }
    }

    let max_disp_w = (disp.rect.w - 12).max(20);
    let mut res_px = (disp.result_font_px as f32).clamp(13.0, 42.0);
    let mut res_style = TextStyle::bold(res_px);
    while res_px > 13.0 && measure_text_px(display_text, res_style) > max_disp_w {
        res_px = (res_px - 2.0).max(13.0);
        res_style = TextStyle::bold(res_px);
    }
    let res_w = measure_text_px(display_text, res_style);
    let res_h = text_line_h(res_style);
    let res_x = (disp.rect.right() - res_w - 6).max(disp.rect.x + 4);
    let res_y = if let Some(hist_r) = disp.history_rect {
        hist_r.bottom() + (disp.rect.bottom() - hist_r.bottom() - res_h).max(0) / 2
    } else {
        disp.rect.y + (disp.rect.h - res_h).max(0) / 2
    };
    draw_text_rgba32(
        pixels,
        stride_px,
        res_x,
        res_y,
        display_text,
        rgba_arr(disp.text_color),
        res_style,
        disp.rect.right() - 2,
    );

    if let Some(mem_r) = disp.memory_indicator_rect {
        if memory_set {
            let m_style = TextStyle::bold(11.0);
            let mw = measure_text_px("M", m_style);
            let mh = text_line_h(m_style);
            let mx = mem_r.x + (mem_r.w - mw).max(0) / 2;
            let my = mem_r.y + (mem_r.h - mh).max(0) / 2;
            draw_text_rgba32(pixels, stride_px, mx, my, "M", [0, 0, 0, 255], m_style, mem_r.right());
        }
    } else if memory_set && matches!(layout.edition, CalcEdition::Win7Aero | CalcEdition::Win81Metro) {
        let m_style = TextStyle::bold(11.0);
        let mh = text_line_h(m_style);
        let mx = disp.rect.x + 6;
        let my = (disp.rect.bottom() - mh - 4).max(disp.rect.y + 2);
        draw_text_rgba32(
            pixels,
            stride_px,
            mx,
            my,
            "M",
            rgba_arr(disp.text_color),
            m_style,
            disp.rect.right() - 4,
        );
    }

    // Button labels (crisp TrueType).
    for btn in &layout.buttons {
        let mem_disabled = btn.role == CalcButtonRole::MemoryBar
            && !memory_set
            && matches!(btn.id, IDC_MCLEAR | IDC_RECALL | IDC_MEMLIST);
        let is_pressed = !mem_disabled && pressed_id == Some(btn.id);
        let is_hovered = !mem_disabled && hovered_id == Some(btn.id);
        let fg = if mem_disabled {
            [0x9A, 0x9A, 0x9A, 0xFF]
        } else if layout.edition == CalcEdition::Win10Uwp
            && btn.role == CalcButtonRole::Equals
            && is_hovered
        {
            [0xFF, 0xFF, 0xFF, 0xFF]
        } else {
            rgba_arr(btn.text_color)
        };
        let is_digit = btn.role == CalcButtonRole::Digit;
        let base_sz = if btn.rect.h >= 40 {
            if is_digit { 15.0 } else { 13.0 }
        } else if btn.rect.h >= 28 {
            if is_digit { 13.0 } else { 11.5 }
        } else {
            10.5
        };
        let style = if is_digit || btn.role == CalcButtonRole::Equals {
            TextStyle::bold(base_sz)
        } else {
            TextStyle::regular(base_sz)
        };
        let shift = if is_pressed { 1 } else { 0 };
        if draw_calc_vector_label_aa(pixels, iw, ih, btn.rect, btn.label, fg, style, shift) {
            continue;
        }
        let lw = measure_text_px(btn.label, style);
        let lh = text_line_h(style);
        let tx = btn.rect.x + (btn.rect.w - lw).max(0) / 2 + shift;
        let ty = btn.rect.y + (btn.rect.h - lh).max(0) / 2 + shift;
        draw_text_rgba32(
            pixels,
            stride_px,
            tx,
            ty,
            btn.label,
            fg,
            style,
            btn.rect.right() - 1,
        );
    }
}

/// Interactive hit result inside the Calculator History flyout panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryPanelHit {
    Entry(usize),
    Clear,
    InsidePanel,
    Outside,
}

/// Computed pixel geometry for the Calculator History flyout overlay.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcHistoryPanelLayout {
    pub panel_rect: Rect,
    pub entry_rects: Vec<(usize, Rect)>,
    pub clear_btn_rect: Option<Rect>,
}

impl CalcHistoryPanelLayout {
    pub fn hit_test(&self, x: i32, y: i32) -> HistoryPanelHit {
        if let Some(cr) = self.clear_btn_rect {
            if cr.contains_point(x, y) {
                return HistoryPanelHit::Clear;
            }
        }
        for &(idx, r) in &self.entry_rects {
            if r.contains_point(x, y) {
                return HistoryPanelHit::Entry(idx);
            }
        }
        if self.panel_rect.contains_point(x, y) {
            HistoryPanelHit::InsidePanel
        } else {
            HistoryPanelHit::Outside
        }
    }
}

/// Computes responsive pixel geometry for the History flyout panel covering the keypad zone.
pub fn compute_calc_history_panel_layout(
    layout: &CalcLayout,
    entry_count: usize,
) -> CalcHistoryPanelLayout {
    let top = layout.display.rect.bottom().min(layout.client_rect.y + layout.client_rect.h / 3);
    let panel_rect = Rect::new(
        layout.client_rect.x,
        top,
        layout.client_rect.w,
        (layout.client_rect.bottom() - top).max(60),
    );
    let footer_h = 34;
    let header_h = 26;
    let list_top = panel_rect.y + header_h + 4;
    let list_bottom = panel_rect.bottom() - footer_h - 4;
    let row_h = 44;
    let mut entry_rects = Vec::new();
    let mut y = list_top;
    for i in 0..entry_count {
        if y + row_h > list_bottom {
            break;
        }
        entry_rects.push((i, Rect::new(panel_rect.x + 8, y, (panel_rect.w - 16).max(20), row_h)));
        y += row_h + 4;
    }
    let clear_btn_rect = if entry_count > 0 {
        Some(Rect::new(
            panel_rect.right() - 38,
            panel_rect.bottom() - footer_h + 2,
            30,
            28,
        ))
    } else {
        None
    };
    CalcHistoryPanelLayout {
        panel_rect,
        entry_rects,
        clear_btn_rect,
    }
}

/// Renders Calculator plus an optional interactive History flyout panel showing
/// `(expression, result)` entries and a crisp AA Clear button.
#[allow(clippy::too_many_arguments)]
pub fn render_calc_variant_with_history_rgba32(
    layout: &CalcLayout,
    display_text: &str,
    history_text: &str,
    history_open: bool,
    history_entries: &[(String, String)],
    hovered_id: Option<u16>,
    pressed_id: Option<u16>,
    hovered_history_idx: Option<usize>,
    memory_set: bool,
    pixels: &mut [u8],
    width: u32,
    height: u32,
) {
    let effective_pressed = if history_open {
        Some(IDC_HISTORY_TOGGLE)
    } else {
        pressed_id
    };
    render_calc_variant_rgba32(
        layout,
        display_text,
        history_text,
        hovered_id,
        effective_pressed,
        memory_set,
        pixels,
        width,
        height,
    );
    if !history_open {
        return;
    }

    let stride_px = width as usize;
    let iw = width as i32;
    let ih = height as i32;
    let panel = compute_calc_history_panel_layout(layout, history_entries.len());

    {
        let mut canvas = Canvas::new(pixels, iw, ih);
        // Elevated flyout surface with subtle top border.
        canvas.fill_rect(panel.panel_rect, Rgba::from_hex(0xF9F9F9));
        canvas.draw_hline(
            panel.panel_rect.x,
            panel.panel_rect.right() - 1,
            panel.panel_rect.y,
            Rgba::from_hex(0xD4D4D4),
        );
        for &(idx, r) in &panel.entry_rects {
            if hovered_history_idx == Some(idx) {
                canvas.fill_rounded_rect(r, 4, Rgba::from_hex(0xEAEAEA));
            }
        }
        if let Some(cr) = panel.clear_btn_rect {
            if hovered_id == Some(IDC_HISTORY_CLEAR) {
                canvas.fill_rounded_rect(cr, 4, Rgba::from_hex(0xE6E6E6));
            }
        }
    }

    // Header title
    let hdr_style = TextStyle::bold(12.0);
    draw_text_rgba32(
        pixels,
        stride_px,
        panel.panel_rect.x + 12,
        panel.panel_rect.y + 7,
        "History",
        [0x1A, 0x1A, 0x1A, 0xFF],
        hdr_style,
        panel.panel_rect.right() - 12,
    );

    if history_entries.is_empty() {
        let empty_style = TextStyle::regular(12.0);
        draw_text_rgba32(
            pixels,
            stride_px,
            panel.panel_rect.x + 12,
            panel.panel_rect.y + 38,
            "There's no history yet",
            [0x66, 0x66, 0x66, 0xFF],
            empty_style,
            panel.panel_rect.right() - 12,
        );
    } else {
        let expr_style = TextStyle::regular(11.0);
        let val_style = TextStyle::bold(16.0);
        for &(idx, r) in &panel.entry_rects {
            if let Some((expr, val)) = history_entries.get(idx) {
                let ew = measure_text_px(expr, expr_style);
                let ex = (r.right() - ew - 8).max(r.x + 4);
                draw_text_rgba32(
                    pixels,
                    stride_px,
                    ex,
                    r.y + 4,
                    expr,
                    [0x66, 0x66, 0x66, 0xFF],
                    expr_style,
                    r.right() - 4,
                );
                let vw = measure_text_px(val, val_style);
                let vx = (r.right() - vw - 8).max(r.x + 4);
                draw_text_rgba32(
                    pixels,
                    stride_px,
                    vx,
                    r.y + 20,
                    val,
                    [0x11, 0x11, 0x11, 0xFF],
                    val_style,
                    r.right() - 4,
                );
            }
        }
    }

    if let Some(cr) = panel.clear_btn_rect {
        draw_trash_icon_aa(pixels, iw, ih, cr, [0x22, 0x22, 0x22, 0xFF]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    thread_local! {
        static RECORDED_TEXT: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    fn record_draw(
        _buf: &mut [u8],
        _stride_px: usize,
        _x: i32,
        _y: i32,
        text: &str,
        _rgba: [u8; 4],
        _style: TextStyle,
        _max_x: i32,
    ) {
        RECORDED_TEXT.with(|v| v.borrow_mut().push(text.to_string()));
    }

    fn record_measure(text: &str, style: TextStyle) -> i32 {
        RECORDED_TEXT.with(|v| v.borrow_mut().push(text.to_string()));
        let char_w = (style.size_px * 0.55).round().max(4.0) as i32;
        (text.chars().count() as i32) * char_w
    }

    #[test]
    fn calc_all_editions_never_pass_non_ascii_to_text_renderer() {
        let _guard =
            crate::ported::text_render::install_host_text_renderer(record_draw, record_measure);
        for ed in CalcEdition::ALL {
            RECORDED_TEXT.with(|v| v.borrow_mut().clear());
            let (w, h) = ed.default_client_size();
            let layout = compute_calc_layout(ed, Rect::new(0, 0, w, h));
            let mut fb = vec![0u8; (w as usize) * (h as usize) * 4];
            render_calc_variant_rgba32(
                &layout,
                "0",
                "12 + 3 =",
                None,
                None,
                false,
                &mut fb,
                w as u32,
                h as u32,
            );
            RECORDED_TEXT.with(|v| {
                for s in v.borrow().iter() {
                    assert!(
                        s.bytes().all(|b| (0x20..=0x7E).contains(&b)),
                        "{:?} passed non-ASCII string {:?} to host text renderer",
                        ed,
                        s
                    );
                }
            });
        }
    }

    #[test]
    fn calc_vector_glyphs_draw_visible_pixels_for_all_non_ascii_labels() {
        let labels = ["←", "±", "√", "÷", "×", "−", "⌫", "x²", "²√x", "¹/x"];
        let rect = Rect::new(4, 4, 44, 34);
        let bg = [0xF0u8, 0xF0, 0xF0, 0xFF];
        let fg = [0x1Au8, 0x1A, 0x1A, 0xFF];
        for label in labels {
            let mut fb = vec![0u8; 56 * 44 * 4];
            for px in fb.chunks_exact_mut(4) {
                px.copy_from_slice(&bg);
            }
            let drawn = draw_calc_vector_label_aa(
                &mut fb,
                56,
                44,
                rect,
                label,
                fg,
                TextStyle::regular(12.0),
                0,
            );
            assert!(drawn, "label {:?} was not handled by vector renderer", label);
            let mut ink_pixels = 0usize;
            for y in rect.y..rect.bottom() {
                for x in rect.x..rect.right() {
                    let idx = ((y as usize) * 56 + (x as usize)) * 4;
                    if fb[idx] != bg[0] || fb[idx + 1] != bg[1] || fb[idx + 2] != bg[2] {
                        ink_pixels += 1;
                    }
                }
            }
            assert!(
                ink_pixels >= 8,
                "label {:?} drew only {} ink pixels",
                label,
                ink_pixels
            );
        }
    }

    #[test]
    fn calc_variants_memory_indicator_and_history_toggle_visual_states() {
        // Win7 Aero and Win8.1 Metro draw 'M' inside the LCD display when memory_set == true.
        for ed in [CalcEdition::Win7Aero, CalcEdition::Win81Metro] {
            let (w, h) = ed.default_client_size();
            let layout = compute_calc_layout(ed, Rect::new(0, 0, w, h));
            let mut no_mem = vec![0u8; (w as usize) * (h as usize) * 4];
            let mut with_mem = vec![0u8; (w as usize) * (h as usize) * 4];
            render_calc_variant_rgba32(
                &layout,
                "42",
                "",
                None,
                None,
                false,
                &mut no_mem,
                w as u32,
                h as u32,
            );
            render_calc_variant_rgba32(
                &layout,
                "42",
                "",
                None,
                None,
                true,
                &mut with_mem,
                w as u32,
                h as u32,
            );
            assert_ne!(
                no_mem, with_mem,
                "{:?} must visually render M indicator when memory_set is true",
                ed
            );
        }

        // Win10 UWP and Win11 Fluent show distinct memory bar active state and History toggle open state.
        for ed in [CalcEdition::Win10Uwp, CalcEdition::Win11Fluent] {
            let (w, h) = ed.default_client_size();
            let layout = compute_calc_layout(ed, Rect::new(0, 0, w, h));
            let mut no_mem = vec![0u8; (w as usize) * (h as usize) * 4];
            let mut with_mem = vec![0u8; (w as usize) * (h as usize) * 4];
            render_calc_variant_rgba32(
                &layout,
                "12",
                "7 + 5 =",
                None,
                None,
                false,
                &mut no_mem,
                w as u32,
                h as u32,
            );
            render_calc_variant_rgba32(
                &layout,
                "12",
                "7 + 5 =",
                None,
                None,
                true,
                &mut with_mem,
                w as u32,
                h as u32,
            );
            assert_ne!(
                no_mem, with_mem,
                "{:?} must distinguish active vs disabled memory bar state",
                ed
            );

            let entries = vec![("7 + 5 =".to_string(), "12".to_string())];
            let mut closed = vec![0u8; (w as usize) * (h as usize) * 4];
            let mut open = vec![0u8; (w as usize) * (h as usize) * 4];
            render_calc_variant_with_history_rgba32(
                &layout,
                "12",
                "7 + 5 =",
                false,
                &entries,
                None,
                None,
                None,
                true,
                &mut closed,
                w as u32,
                h as u32,
            );
            render_calc_variant_with_history_rgba32(
                &layout,
                "12",
                "7 + 5 =",
                true,
                &entries,
                None,
                None,
                Some(0),
                true,
                &mut open,
                w as u32,
                h as u32,
            );
            assert_ne!(closed, open, "{:?} history flyout must visibly render when open", ed);
        }
    }
}
