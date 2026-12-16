// PORT-REF: calc.exe:sciproc.c:CalcWndProc
// PORT-REF: calc.exe:sciproc.c:SubDispEditProc
// PORT-REF: calc.exe:calc.c:ParseCmdLine
// PORT-REF: calc.exe:calc.c:InitSciCalc
// PORT-REF: calc.exe:calc.rc:IDA_ACCELTABLE

//! 1:1 port of `CalcWndProc`, `SubDispEditProc`, `ParseCmdLine`, and
//! `IDA_ACCELTABLE` keyboard accelerator dispatch from NT 5.1 `calc.exe`.

use super::engine::{CalcEngine, CalcView, C_NUM_MAX_DIGITS};
use super::rc::*;
use super::stat_and_math::{flip_the_bit, CalcHistory};
use super::ui::{native_pixel_size, render_calc_rgba32, CalcLayout};

// Win32 message constants used by CalcWndProc (sciproc.c)
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_CTLCOLORSTATIC: u32 = 0x0138;
pub const WM_MOUSEFIRST: u32 = 0x0200;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_MOUSELAST: u32 = 0x020A;

pub const SC_CLOSE: usize = 0xF060;
pub const SIZE_RESTORED: usize = 0;
pub const SIZE_MINIMIZED: usize = 1;

// Custom draw constants (commctrl.h / sciproc.c WM_NOTIFY)
pub const NM_CUSTOMDRAW: u32 = (-12i32) as u32;
pub const CDDS_PREERASE: u32 = 0x0000_0003;
pub const CDDS_PREPAINT: u32 = 0x0000_0001;
pub const CDRF_NOTIFYITEMDRAW: isize = 0x0000_0020;
pub const CDRF_SKIPDEFAULT: isize = 0x0000_0004;
pub const CDIS_DISABLED: u32 = 0x0004;

// Virtual key constants for IDA_ACCELTABLE (calc.rc)
pub const VK_BACK: u16 = 0x08;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_INSERT: u16 = 0x2D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_NUMPAD0: u16 = 0x60;
pub const VK_NUMPAD1: u16 = 0x61;
pub const VK_NUMPAD2: u16 = 0x62;
pub const VK_NUMPAD3: u16 = 0x63;
pub const VK_NUMPAD4: u16 = 0x64;
pub const VK_NUMPAD5: u16 = 0x65;
pub const VK_NUMPAD6: u16 = 0x66;
pub const VK_NUMPAD7: u16 = 0x67;
pub const VK_NUMPAD8: u16 = 0x68;
pub const VK_NUMPAD9: u16 = 0x69;
pub const VK_MULTIPLY: u16 = 0x6A;
pub const VK_ADD: u16 = 0x6B;
pub const VK_SUBTRACT: u16 = 0x6D;
pub const VK_DECIMAL: u16 = 0x6E;
pub const VK_DIVIDE: u16 = 0x6F;
pub const VK_F2: u16 = 0x71;
pub const VK_F3: u16 = 0x72;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_F6: u16 = 0x75;
pub const VK_F7: u16 = 0x76;
pub const VK_F8: u16 = 0x77;
pub const VK_F9: u16 = 0x78;
pub const VK_F12: u16 = 0x7B;
pub const VK_OEM_1: u16 = 0xBA;
pub const VK_OEM_PLUS: u16 = 0xBB;
pub const VK_OEM_COMMA: u16 = 0xBC;
pub const VK_OEM_MINUS: u16 = 0xBD;
pub const VK_OEM_PERIOD: u16 = 0xBE;
pub const VK_OEM_2: u16 = 0xBF;
pub const VK_OEM_3: u16 = 0xC0;
pub const VK_OEM_5: u16 = 0xDC;

/// Custom draw request payload for `WM_NOTIFY` (`NMCUSTOMDRAW`).
// PORT-REF: calc.exe:sciproc.c:CalcWndProc
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CustomDrawRequest {
    pub id_from: u16,
    pub code: u32,
    pub draw_stage: u32,
    pub item_state: u32,
}

/// Result of handling `WM_NOTIFY` `NM_CUSTOMDRAW` for a calculator button.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomDrawResult {
    pub lresult: isize,
    pub label: Option<&'static str>,
    pub text_color: u32,
}

/// Accelerator key input event matching `IDA_ACCELTABLE` in `calc.rc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccelInput {
    Char(char),
    VirtKey { vk: u16, ctrl: bool, shift: bool },
}

/// Top-level `SciCalc` dialog window wrapping `CalcEngine` and Win32 window state.
// PORT-REF: calc.exe:sciproc.c:CalcWndProc
#[derive(Debug, Clone)]
pub struct CalcWindow {
    pub engine: CalcEngine,
    pub high_contrast: bool,
    pub paste_enabled: bool,
    pub stat_box_visible: bool,
    pub quit_posted: bool,
    pub quit_code: isize,
    pub last_flashed_button: Option<u16>,
    pub active_menu_id: u16,
    pub active_dialog_id: u16,
    pub viewport_width: i32,
    pub viewport_height: i32,
    pub pressed_control: Option<u16>,
    pub hovered_control: Option<u16>,
    pub pressed_bit: Option<u32>,
    pub history: CalcHistory,
    pub history_open: bool,
    pending_expr_lhs: Option<String>,
    pending_expr_op: Option<&'static str>,
    last_repeat_op: Option<&'static str>,
    last_repeat_rhs: Option<String>,
}

impl CalcWindow {
    /// Create a new `CalcWindow` in Standard mode (NT 5.1 default).
    // PORT-REF: calc.exe:calc.c:WinMain
    pub fn new() -> Self {
        Self::with_view(CalcView::Standard)
    }

    /// Create a new `CalcWindow` in the requested view mode.
    // PORT-REF: calc.exe:calc.c:InitSciCalc
    pub fn with_view(view: CalcView) -> Self {
        let (vw, vh) = native_pixel_size(view);
        let mut win = Self {
            engine: CalcEngine::with_view(view),
            high_contrast: false,
            paste_enabled: false,
            stat_box_visible: false,
            quit_posted: false,
            quit_code: 0,
            last_flashed_button: None,
            active_menu_id: IDM_CALCMENU,
            active_dialog_id: IDD_STANDARD,
            viewport_width: vw,
            viewport_height: vh,
            pressed_control: None,
            hovered_control: None,
            pressed_bit: None,
            history: CalcHistory::default(),
            history_open: false,
            pending_expr_lhs: None,
            pending_expr_op: None,
            last_repeat_op: None,
            last_repeat_rhs: None,
        };
        win.sync_view_resources();
        win
    }

    /// Parse command line flags (`-p:##`, `-r:##`, `-w:##`, `-e`) matching `ParseCmdLine`.
    // PORT-REF: calc.exe:calc.c:ParseCmdLine
    pub fn parse_cmd_line(&mut self, cmd_line: &str) {
        let mut chars = cmd_line.chars().peekable();

        // Skip executable name (possibly quoted).
        while matches!(chars.peek(), Some(' ' | '\t')) {
            chars.next();
        }
        let mut in_quote = false;
        while let Some(&c) = chars.peek() {
            if !in_quote && (c == ' ' || c == '\t') {
                break;
            }
            if c == '"' {
                in_quote = !in_quote;
            }
            chars.next();
        }

        let parse_long = |it: &mut std::iter::Peekable<std::str::Chars<'_>>| -> i32 {
            while matches!(it.peek(), Some(':' | ' ' | '\t')) {
                it.next();
            }
            let mut val: i32 = 0;
            while let Some(&d) = it.peek() {
                if let Some(digit) = d.to_digit(10) {
                    val = val.saturating_mul(10).saturating_add(digit as i32);
                    it.next();
                } else {
                    break;
                }
            }
            val
        };

        while let Some(c) = chars.next() {
            match c {
                'p' | 'P' => {
                    let mut prec = parse_long(&mut chars);
                    if prec > C_NUM_MAX_DIGITS as i32 {
                        prec = C_NUM_MAX_DIGITS as i32;
                    }
                    if prec > 0 {
                        self.engine.n_precision = prec;
                    }
                }
                'r' | 'R' => {
                    let radix = parse_long(&mut chars).clamp(2, 16);
                    self.engine.n_radix = radix;
                }
                'w' | 'W' => {
                    let width = parse_long(&mut chars);
                    if width > 0 {
                        self.engine.dw_word_bit_width = width;
                    }
                }
                'e' | 'E' => {}
                _ => {}
            }
        }
        self.engine.update_max_int_digits();
        self.sync_view_resources();
    }

    /// Synchronize active dialog template and menu bar resource IDs with engine state.
    // PORT-REF: calc.exe:calc.c:InitSciCalc
    pub fn sync_view_resources(&mut self) {
        let prev_dialog = self.active_dialog_id;
        match self.engine.n_calc {
            CalcView::Standard => {
                self.active_dialog_id = IDD_STANDARD;
                self.active_menu_id = IDM_CALCMENU;
            }
            CalcView::Scientific => {
                self.active_dialog_id = IDD_SCIENTIFIC;
                self.active_menu_id = if self.engine.n_radix == 10 {
                    IDM_DECCALCMENU
                } else {
                    IDM_HEXCALCMENU
                };
            }
            CalcView::Programmer => {
                self.active_dialog_id = IDD_PROGRAMMER;
                self.active_menu_id = IDM_PROGCALCMENU;
            }
        }
        if self.active_dialog_id != prev_dialog {
            let (vw, vh) = native_pixel_size(self.engine.n_calc);
            self.viewport_width = vw;
            self.viewport_height = vh;
            self.pressed_control = None;
            self.hovered_control = None;
            self.pressed_bit = None;
        }
        self.stat_box_visible = self.engine.stat_open;
    }

    /// Return the active dialog template (`IDD_STANDARD`, `IDD_SCIENTIFIC`, or `IDD_PROGRAMMER`).
    pub fn active_dialog(&self) -> &'static DialogTemplate {
        match self.engine.n_calc {
            CalcView::Standard => &DIALOG_STANDARD,
            CalcView::Scientific => &DIALOG_SCIENTIFIC,
            CalcView::Programmer => &DIALOG_PROGRAMMER,
        }
    }

    /// Return the active menu bar resource (`IDM_CALCMENU`, `IDM_DECCALCMENU`, `IDM_HEXCALCMENU`, or `IDM_PROGCALCMENU`).
    pub fn active_menu(&self) -> &'static MenuResource {
        match self.active_menu_id {
            IDM_DECCALCMENU => &MENU_SCIENTIFIC_DEC,
            IDM_HEXCALCMENU => &MENU_SCIENTIFIC_HEX,
            IDM_PROGCALCMENU => &MENU_PROGRAMMER,
            _ => &MENU_STANDARD,
        }
    }

    /// Read text of `IDC_DISPLAY`, `IDC_MEMTEXT`, or `IDC_PARTEXT`.
    pub fn get_dlg_item_text(&self, id: u16) -> &str {
        match id {
            IDC_DISPLAY => &self.engine.display_text,
            IDC_MEMTEXT => &self.engine.mem_text,
            IDC_PARTEXT => &self.engine.par_text,
            _ => key_label(id).unwrap_or(""),
        }
    }

    /// Main Win32 window procedure ported 1:1 from `CalcWndProc` in `sciproc.c`.
    // PORT-REF: calc.exe:sciproc.c:CalcWndProc
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, lparam: isize) -> isize {
        match msg {
            WM_INITMENUPOPUP => {
                // Gray out Paste if clipboard text is empty.
                self.paste_enabled = !self.engine.clipboard.is_empty();
                0
            }

            WM_HELP => {
                self.engine.help_requested = true;
                0
            }

            WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u16;
                self.key_down(vk, false, false);
                0
            }

            WM_CHAR => {
                if let Some(ch) = char::from_u32((wparam & 0xFFFF_FFFF) as u32) {
                    self.key_char(ch);
                }
                0
            }

            WM_MOUSEMOVE => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.mouse_move(x, y);
                0
            }

            WM_LBUTTONDOWN => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.mouse_down(x, y);
                0
            }

            WM_LBUTTONUP => {
                let x = (lparam & 0xFFFF) as i16 as i32;
                let y = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                self.mouse_up(x, y);
                0
            }

            WM_COMMAND => {
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                let mut id = (wparam & 0xFFFF) as u16;

                // Translate "%" (IDC_MOD) to IDC_PERCENT in Standard view.
                if id == IDC_MOD && self.engine.n_calc == CalcView::Standard {
                    id = IDC_PERCENT;
                }

                // Accelerator keystroke flashes the corresponding button.
                if notify_code == 1 {
                    self.last_flashed_button = Some(id);
                }

                // Ignore notify commands originating from display/indicator text controls.
                if id == IDC_HISTORY_TOGGLE {
                    self.toggle_history();
                    return 0;
                }
                if id == IDC_HISTORY_CLEAR {
                    self.clear_history();
                    return 0;
                }
                if (IDC_HISTORY_ENTRY_BASE..IDC_HISTORY_ENTRY_BASE + 20).contains(&id) {
                    let idx = (id - IDC_HISTORY_ENTRY_BASE) as usize;
                    self.select_history_entry(idx);
                    return 0;
                }
                if id != IDC_DISPLAY && id != IDC_MEMTEXT && id != IDC_PARTEXT {
                    let op_sym = match id {
                        IDC_ADD => Some("+"),
                        IDC_SUB => Some("-"),
                        IDC_MUL => Some("*"),
                        IDC_DIV => Some("/"),
                        IDC_MOD => Some("Mod"),
                        IDC_PWR => Some("^"),
                        IDC_AND => Some("And"),
                        IDC_OR => Some("Or"),
                        IDC_XOR => Some("Xor"),
                        _ => None,
                    };
                    let pre_rhs = if id == IDC_EQU {
                        Some(self.engine.display_trimmed().trim_end_matches('.').to_string())
                    } else {
                        None
                    };
                    self.engine.process_command(id);
                    if let Some(sym) = op_sym {
                        if !self.engine.b_error {
                            let lhs =
                                self.engine.display_trimmed().trim_end_matches('.').to_string();
                            self.pending_expr_lhs = Some(lhs);
                            self.pending_expr_op = Some(sym);
                        }
                    } else if id == IDC_CLEAR
                        || id == IDM_SC
                        || id == IDM_SSC
                        || id == IDM_PROGRAMMER
                    {
                        self.pending_expr_lhs = None;
                        self.pending_expr_op = None;
                        self.last_repeat_op = None;
                        self.last_repeat_rhs = None;
                    }
                    if id == IDC_EQU && !self.engine.b_error {
                        let res = self.engine.display_trimmed().trim_end_matches('.').to_string();
                        let rhs = pre_rhs.unwrap_or_else(|| res.clone());
                        let expr = match (self.pending_expr_lhs.take(), self.pending_expr_op.take()) {
                            (Some(lhs), Some(op)) => {
                                self.last_repeat_op = Some(op);
                                self.last_repeat_rhs = Some(rhs.clone());
                                format!("{lhs} {op} {rhs} =")
                            }
                            _ => match (self.last_repeat_op, self.last_repeat_rhs.as_deref()) {
                                (Some(op), Some(rep_rhs)) => format!("{rhs} {op} {rep_rhs} ="),
                                _ => format!("{rhs} ="),
                            },
                        };
                        self.history.push(expr, res, self.engine.ghno_num.clone());
                    }
                    self.sync_view_resources();
                }
                0
            }

            WM_CLOSE => {
                if self.engine.stat_open {
                    self.engine.stat_open = false;
                    self.stat_box_visible = false;
                }
                self.quit_posted = true;
                self.quit_code = 0;
                0
            }

            WM_SYSCOMMAND => {
                if (wparam & 0xFFF0) == SC_CLOSE {
                    self.quit_posted = true;
                    self.quit_code = 0;
                }
                0
            }

            WM_CTLCOLORSTATIC => {
                // In Win32 returns COLOR_WINDOW brush for IDC_DISPLAY.
                if (wparam & 0xFFFF) as u16 == IDC_DISPLAY {
                    1
                } else {
                    0
                }
            }

            WM_SETTINGCHANGE => {
                self.engine.display_num();
                0
            }

            WM_SIZE => {
                let nw = (lparam & 0xFFFF) as i16 as i32;
                let nh = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if nw > 0 && nh > 0 {
                    self.viewport_width = nw;
                    self.viewport_height = nh;
                }
                if self.engine.stat_open {
                    if wparam == SIZE_MINIMIZED {
                        self.stat_box_visible = false;
                    } else if wparam == SIZE_RESTORED {
                        self.stat_box_visible = true;
                    }
                }
                0
            }

            _ => 0,
        }
    }

    /// Handle `WM_NOTIFY` `NM_CUSTOMDRAW` for calculator buttons (sciproc.c:179).
    // PORT-REF: calc.exe:sciproc.c:CalcWndProc
    pub fn handle_custom_draw(&self, req: CustomDrawRequest) -> CustomDrawResult {
        if req.code == NM_CUSTOMDRAW && is_valid_id(req.id_from) {
            if req.draw_stage == CDDS_PREERASE {
                return CustomDrawResult {
                    lresult: CDRF_NOTIFYITEMDRAW,
                    label: None,
                    text_color: 0,
                };
            }
            if req.draw_stage == CDDS_PREPAINT {
                let is_std = self.engine.n_calc == CalcView::Standard;
                let color = if (req.item_state & CDIS_DISABLED) != 0 {
                    0x0080_8080 // COLOR_GRAYTEXT
                } else {
                    get_key_color(req.id_from, is_std, self.high_contrast)
                };
                return CustomDrawResult {
                    lresult: CDRF_SKIPDEFAULT,
                    label: key_label(req.id_from),
                    text_color: color,
                };
            }
        }
        CustomDrawResult {
            lresult: 0,
            label: None,
            text_color: 0,
        }
    }

    /// Subclassed display edit control proc: filters all mouse messages.
    // PORT-REF: calc.exe:sciproc.c:SubDispEditProc
    pub fn sub_disp_edit_proc(msg: u32) -> bool {
        (WM_MOUSEFIRST..=WM_MOUSELAST).contains(&msg)
    }

    /// Translate a key event through `IDA_ACCELTABLE` (calc.rc:331) into a `WM_COMMAND` ID.
    // PORT-REF: calc.exe:calc.rc:IDA_ACCELTABLE
    pub fn translate_accelerator(input: AccelInput) -> Option<u16> {
        match input {
            AccelInput::Char(ch) => match ch {
                '0' => Some(IDC_0),
                '1' => Some(IDC_1),
                '2' => Some(IDC_2),
                '3' => Some(IDC_3),
                '4' => Some(IDC_4),
                '5' => Some(IDC_5),
                '6' => Some(IDC_6),
                '7' => Some(IDC_7),
                '8' => Some(IDC_8),
                '9' => Some(IDC_9),
                '!' => Some(IDC_FAC),
                '#' => Some(IDC_CUB),
                '@' => Some(IDC_SQR),
                '/' => Some(IDC_DIV),
                '*' => Some(IDC_MUL),
                '%' => Some(IDC_MOD),
                '-' => Some(IDC_SUB),
                '=' => Some(IDC_EQU),
                '+' => Some(IDC_ADD),
                '&' => Some(IDC_AND),
                '|' => Some(IDC_OR),
                '~' => Some(IDC_COM),
                '^' => Some(IDC_XOR),
                '(' => Some(IDC_OPENP),
                ')' => Some(IDC_CLOSEP),
                ';' => Some(IDC_CHOP),
                '<' => Some(IDC_LSHF),
                '.' | ',' => Some(IDC_PNT),
                '\x08' => Some(IDC_BACK),   // Backspace
                '\x1B' => Some(IDC_CLEAR),  // Escape
                '\n' => Some(IDC_EQU),      // Linefeed / Enter
                '\x03' => Some(IDM_COPY),   // Ctrl+C
                '\x16' => Some(IDM_PASTE),  // Ctrl+V
                '\x13' => Some(IDC_STAT),   // Ctrl+S
                '\x0D' => Some(IDC_STORE),  // Ctrl+M
                '\x10' => Some(IDC_MPLUS),  // Ctrl+P
                '\x11' => Some(IDC_MMINUS), // Ctrl+Q
                '\x0C' => Some(IDC_MCLEAR), // Ctrl+L
                '\x12' => Some(IDC_RECALL), // Ctrl+R
                '\x01' => Some(IDC_AVE),    // Ctrl+A
                '\x14' => Some(IDC_B_SUM),  // Ctrl+T
                '\x04' => Some(IDC_DEV),    // Ctrl+D
                _ => None,
            },
            AccelInput::VirtKey { vk, ctrl, shift } => {
                if ctrl && shift && vk == b'K' as u16 {
                    return Some(IDM_ABOUT);
                }
                if ctrl && vk == VK_INSERT {
                    return Some(IDM_COPY);
                }
                if shift && vk == VK_INSERT {
                    return Some(IDM_PASTE);
                }
                if ctrl {
                    return match vk {
                        x if x == b'C' as u16 => Some(IDM_COPY),
                        x if x == b'V' as u16 => Some(IDM_PASTE),
                        x if x == b'S' as u16 => Some(IDC_STAT),
                        x if x == b'M' as u16 => Some(IDC_STORE),
                        x if x == b'P' as u16 => Some(IDC_MPLUS),
                        x if x == b'Q' as u16 => Some(IDC_MMINUS),
                        x if x == b'L' as u16 => Some(IDC_MCLEAR),
                        x if x == b'R' as u16 => Some(IDC_RECALL),
                        x if x == b'A' as u16 => Some(IDC_AVE),
                        x if x == b'T' as u16 => Some(IDC_B_SUM),
                        x if x == b'D' as u16 => Some(IDC_DEV),
                        _ => None,
                    };
                }
                if shift {
                    match vk {
                        x if x == b'1' as u16 => return Some(IDC_FAC),
                        x if x == b'2' as u16 => return Some(IDC_SQR),
                        x if x == b'3' as u16 => return Some(IDC_CUB),
                        x if x == b'5' as u16 => return Some(IDC_MOD),
                        x if x == b'6' as u16 => return Some(IDC_XOR),
                        x if x == b'7' as u16 => return Some(IDC_AND),
                        x if x == b'8' as u16 => return Some(IDC_MUL),
                        x if x == b'9' as u16 => return Some(IDC_OPENP),
                        x if x == b'0' as u16 => return Some(IDC_CLOSEP),
                        VK_OEM_PLUS => return Some(IDC_ADD),
                        VK_OEM_COMMA => return Some(IDC_LSHF),
                        VK_OEM_5 => return Some(IDC_OR),
                        VK_OEM_3 => return Some(IDC_COM),
                        _ => {}
                    }
                }
                match vk {
                    VK_BACK => Some(IDC_BACK),
                    VK_DELETE => Some(IDC_CENTR),
                    VK_ESCAPE => Some(IDC_CLEAR),
                    VK_F2 => Some(IDM_DEG),
                    VK_F3 => Some(IDM_RAD),
                    VK_F4 => Some(IDM_GRAD),
                    VK_F5 => Some(IDM_HEX),
                    VK_F6 => Some(IDM_DEC),
                    VK_F7 => Some(IDM_OCT),
                    VK_F8 => Some(IDM_BIN),
                    VK_F9 => Some(IDC_SIGN),
                    VK_F12 => Some(IDM_QWORD),
                    VK_NUMPAD0..=VK_NUMPAD9 => Some(IDC_0 + (vk - VK_NUMPAD0)),
                    VK_MULTIPLY => Some(IDC_MUL),
                    VK_ADD => Some(IDC_ADD),
                    VK_SUBTRACT => Some(IDC_SUB),
                    VK_DECIMAL => Some(IDC_PNT),
                    VK_DIVIDE => Some(IDC_DIV),
                    VK_OEM_PLUS => Some(IDC_EQU),
                    VK_OEM_MINUS => Some(IDC_SUB),
                    VK_OEM_PERIOD | VK_OEM_COMMA => Some(IDC_PNT),
                    VK_OEM_2 => Some(IDC_DIV),
                    VK_OEM_1 => Some(IDC_CHOP),
                    VK_RETURN => Some(IDC_EQU),
                    VK_INSERT => Some(IDC_DATA),
                    x if (b'0' as u16..=b'9' as u16).contains(&x) => {
                        Some(IDC_0 + (x - b'0' as u16))
                    }
                    x if x == b'A' as u16 => Some(IDC_A),
                    x if x == b'B' as u16 => Some(IDC_B),
                    x if x == b'C' as u16 => Some(IDC_C),
                    x if x == b'D' as u16 => Some(IDC_D),
                    x if x == b'E' as u16 => Some(IDC_E),
                    x if x == b'F' as u16 => Some(IDC_F),
                    x if x == b'S' as u16 => Some(IDC_SIN),
                    x if x == b'O' as u16 => Some(IDC_COS),
                    x if x == b'T' as u16 => Some(IDC_TAN),
                    x if x == b'R' as u16 => Some(IDC_REC),
                    x if x == b'Y' as u16 => Some(IDC_PWR),
                    x if x == b'M' as u16 => Some(IDC_DMS),
                    x if x == b'N' as u16 => Some(IDC_LN),
                    x if x == b'L' as u16 => Some(IDC_LOG),
                    x if x == b'V' as u16 => Some(IDC_FE),
                    x if x == b'X' as u16 => Some(IDC_EXP),
                    x if x == b'I' as u16 => Some(IDC_INV),
                    x if x == b'H' as u16 => Some(IDC_HYP),
                    x if x == b'P' as u16 => Some(IDC_PI),
                    _ => None,
                }
            }
        }
    }

    /// Convenience helper: translate an accelerator key and dispatch it via `WM_COMMAND`.
    pub fn send_accelerator(&mut self, input: AccelInput) -> bool {
        if let Some(id) = Self::translate_accelerator(input) {
            let wparam = (1usize << 16) | (id as usize);
            self.wnd_proc(WM_COMMAND, wparam, 0);
            true
        } else {
            false
        }
    }

    /// Convenience helper: simulate a button click (`WM_COMMAND` with notify code 0).
    pub fn click(&mut self, id: u16) {
        self.wnd_proc(WM_COMMAND, id as usize, 0);
    }

    /// Set the client viewport dimensions in pixels used for hit-testing and rendering.
    pub fn set_viewport(&mut self, width: i32, height: i32) {
        if width > 0 && height > 0 {
            self.viewport_width = width;
            self.viewport_height = height;
        }
    }

    /// Compute the current pixel layout for the active viewport.
    pub fn layout(&self) -> CalcLayout {
        CalcLayout::compute(self, self.viewport_width, self.viewport_height)
    }

    /// Hit-test a client pixel coordinate against visible, enabled interactive controls.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<u16> {
        self.layout().hit_test(x, y)
    }

    /// Hit-test a client pixel coordinate against enabled Programmer mode bit cells.
    pub fn hit_test_bit(&self, x: i32, y: i32) -> Option<u32> {
        self.layout().hit_test_bit(x, y)
    }

    /// Update hovered control state on pointer motion.
    pub fn mouse_move(&mut self, x: i32, y: i32) -> Option<u16> {
        let hit = self.hit_test(x, y);
        self.hovered_control = hit;
        hit
    }

    /// Handle left mouse button press at client pixel `(x, y)`.
    pub fn mouse_down(&mut self, x: i32, y: i32) -> Option<u16> {
        let layout = self.layout();
        self.pressed_control = None;
        self.pressed_bit = None;
        if let Some(id) = layout.hit_test(x, y) {
            self.pressed_control = Some(id);
            self.hovered_control = Some(id);
            return Some(id);
        }
        if let Some(bit) = layout.hit_test_bit(x, y) {
            self.pressed_bit = Some(bit);
        }
        None
    }

    /// Toggles the History flyout panel open or closed.
    pub fn toggle_history(&mut self) {
        self.history_open = !self.history_open;
    }

    /// Clears all recorded calculation history entries.
    pub fn clear_history(&mut self) {
        self.history.clear();
    }

    /// Restores the result of the history entry at `index` into the calculator display
    /// and closes the History flyout panel. Returns `true` if `index` existed.
    pub fn select_history_entry(&mut self, index: usize) -> bool {
        let Some(entry) = self.history.entries().get(index).cloned() else {
            return false;
        };
        self.engine.process_command(IDC_CLEAR);
        self.pending_expr_lhs = None;
        self.pending_expr_op = None;
        self.last_repeat_op = None;
        self.last_repeat_rhs = None;
        let mut neg = false;
        for ch in entry.result_text.chars() {
            match ch {
                '-' => neg = true,
                '0'..='9' => {
                    let digit = (ch as u8 - b'0') as u16;
                    self.engine.process_command(IDC_0 + digit);
                }
                '.' => {
                    self.engine.process_command(IDC_PNT);
                }
                'A'..='F' | 'a'..='f' if self.engine.n_radix == 16 => {
                    let upper = ch.to_ascii_uppercase() as u8;
                    self.engine.process_command(IDC_A + (upper - b'A') as u16);
                }
                _ => {}
            }
        }
        if neg {
            self.engine.process_command(IDC_SIGN);
        }
        self.history_open = false;
        self.sync_view_resources();
        true
    }

    /// Handle left mouse button release at client pixel `(x, y)`.
    /// Fires the pressed control command (or flips the pressed bit in Programmer mode)
    /// only when released over the same enabled target.
    pub fn mouse_up(&mut self, x: i32, y: i32) -> Option<u16> {
        let layout = self.layout();
        let prev_ctrl = self.pressed_control.take();
        let prev_bit = self.pressed_bit.take();
        let hit_ctrl = layout.hit_test(x, y);
        self.hovered_control = hit_ctrl;

        if let (Some(pressed_id), Some(released_id)) = (prev_ctrl, hit_ctrl) {
            if pressed_id == released_id {
                self.click(released_id);
                return Some(released_id);
            }
        }
        if self.history_open && hit_ctrl.is_none() {
            if let Some(panel) = layout.history_panel_rect {
                if !panel.contains(x, y) && !layout.history_btn_rect.contains(x, y) {
                    self.history_open = false;
                    return None;
                }
            }
        }
        if let (Some(pressed_bit), Some(released_bit)) = (prev_bit, layout.hit_test_bit(x, y)) {
            if pressed_bit == released_bit {
                flip_the_bit(&mut self.engine, released_bit);
            }
        }
        None
    }

    /// Handle a virtual key press (`WM_KEYDOWN` / accelerator).
    pub fn key_down(&mut self, vk: u16, ctrl: bool, shift: bool) -> bool {
        self.send_accelerator(AccelInput::VirtKey { vk, ctrl, shift })
    }

    /// Handle a typed character (`WM_CHAR`), supporting digits `0-9`, operators
    /// `+-*/=`, Enter (`\r`/`\n`), Escape (`\x1B`), Backspace (`\x08`), decimal
    /// point, hex `A-F`, and scientific letter shortcuts.
    pub fn key_char(&mut self, ch: char) -> bool {
        let id = match ch {
            '\r' | '\n' => Some(IDC_EQU),
            '\x08' => Some(IDC_BACK),
            '\x1B' => Some(IDC_CLEAR),
            'a'..='f' | 'A'..='F' if self.engine.n_radix == 16 => {
                let upper = ch.to_ascii_uppercase() as u8;
                Some(IDC_A + (upper - b'A') as u16)
            }
            'a'..='z' | 'A'..='Z' => {
                let upper = ch.to_ascii_uppercase() as u16;
                Self::translate_accelerator(AccelInput::VirtKey {
                    vk: upper,
                    ctrl: false,
                    shift: false,
                })
            }
            _ => Self::translate_accelerator(AccelInput::Char(ch)),
        };
        if let Some(cmd) = id {
            let wparam = (1usize << 16) | (cmd as usize);
            self.wnd_proc(WM_COMMAND, wparam, 0);
            true
        } else {
            false
        }
    }

    /// Render the interactive Calculator window into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, buf: &mut [u8], stride_px: usize, height: usize) {
        render_calc_rgba32(self, buf, stride_px, height);
    }
}

impl Default for CalcWindow {
    fn default() -> Self {
        Self::new()
    }
}
