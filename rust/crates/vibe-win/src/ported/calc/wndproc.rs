// PORT-REF: calc.exe:sciproc.c:CalcWndProc
// PORT-REF: calc.exe:sciproc.c:SubDispEditProc
// PORT-REF: calc.exe:calc.c:ParseCmdLine
// PORT-REF: calc.exe:calc.c:InitSciCalc
// PORT-REF: calc.exe:calc.rc:IDA_ACCELTABLE

//! 1:1 port of `CalcWndProc`, `SubDispEditProc`, `ParseCmdLine`, and
//! `IDA_ACCELTABLE` keyboard accelerator dispatch from NT 5.1 `calc.exe`.

use super::engine::{CalcEngine, CalcView, C_NUM_MAX_DIGITS};
use super::rc::*;

// Win32 message constants used by CalcWndProc (sciproc.c)
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_SETTINGCHANGE: u32 = 0x001A;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_CTLCOLORSTATIC: u32 = 0x0138;
pub const WM_MOUSEFIRST: u32 = 0x0200;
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
pub const VK_ADD: u16 = 0x6B;
pub const VK_F2: u16 = 0x71;
pub const VK_F3: u16 = 0x72;
pub const VK_F4: u16 = 0x73;
pub const VK_F5: u16 = 0x74;
pub const VK_F6: u16 = 0x75;
pub const VK_F7: u16 = 0x76;
pub const VK_F8: u16 = 0x77;
pub const VK_F9: u16 = 0x78;
pub const VK_F12: u16 = 0x7B;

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
        }
        self.stat_box_visible = self.engine.stat_open;
    }

    /// Return the active dialog template (`IDD_STANDARD` or `IDD_SCIENTIFIC`).
    pub fn active_dialog(&self) -> &'static DialogTemplate {
        match self.engine.n_calc {
            CalcView::Standard => &DIALOG_STANDARD,
            CalcView::Scientific => &DIALOG_SCIENTIFIC,
        }
    }

    /// Return the active menu bar resource (`IDM_CALCMENU`, `IDM_DECCALCMENU`, or `IDM_HEXCALCMENU`).
    pub fn active_menu(&self) -> &'static MenuResource {
        match self.active_menu_id {
            IDM_DECCALCMENU => &MENU_SCIENTIFIC_DEC,
            IDM_HEXCALCMENU => &MENU_SCIENTIFIC_HEX,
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
    pub fn wnd_proc(&mut self, msg: u32, wparam: usize, _lparam: isize) -> isize {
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
                if id != IDC_DISPLAY && id != IDC_MEMTEXT && id != IDC_PARTEXT {
                    self.engine.process_command(id);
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
                '\x03' => Some(IDM_COPY),   // Ctrl+C
                '\x16' => Some(IDM_PASTE),  // Ctrl+V
                '\x13' => Some(IDC_STAT),   // Ctrl+S
                '\x0D' => Some(IDC_STORE),  // Ctrl+M
                '\x10' => Some(IDC_MPLUS),  // Ctrl+P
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
                        x if x == b'L' as u16 => Some(IDC_MCLEAR),
                        x if x == b'R' as u16 => Some(IDC_RECALL),
                        x if x == b'A' as u16 => Some(IDC_AVE),
                        x if x == b'T' as u16 => Some(IDC_B_SUM),
                        x if x == b'D' as u16 => Some(IDC_DEV),
                        _ => None,
                    };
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
                    VK_ADD => Some(IDC_ADD),
                    VK_RETURN => Some(IDC_EQU),
                    VK_INSERT => Some(IDC_DATA),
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
}

impl Default for CalcWindow {
    fn default() -> Self {
        Self::new()
    }
}
