#![forbid(unsafe_code)]

//! Statistics box, math/display/watchdog helpers, help ID lookup, and
//! Windows 10/11 Calculator extensions (History, Date Calculation, Unit Converter).

use super::engine::{AngleMode, CalcEngine, CalcNum, CalcView, NumFmt, WordWidth, CHOP_MASKS};
use super::rc::*;

/// Alias for `IDC_FOCUS` ("RET" button in `IDD_SB`).
pub const IDC_RET: u16 = IDC_FOCUS;

/// Alias for `IDC_B_SUM` ("Sum" button in Scientific mode).
pub const IDC_SUM: u16 = IDC_B_SUM;

/// Window message constants used by `StatBoxProc` and `TimeOutDlgProc`.
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;

/// Listbox notification code for double-click (`LBN_DBLCLK`).
pub const LBN_DBLCLK: u16 = 2;

/// Dialog result IDs for `TimeOutDlgProc` and `vAssert`.
pub const IDYES: isize = 6;
pub const IDNO: isize = 7;
pub const IDCANCEL: isize = 2;
pub const IDABORT: isize = 3;
pub const IDRETRY: isize = 4;
pub const IDIGNORE: isize = 5;

/// Watchdog timeout thresholds in milliseconds (`scicalc.h`).
pub const CMS_CALC_TIMEOUT: u32 = 10_000;
pub const CMS_MAX_TIMEOUT: u32 = 60_000;

/// Allocation chunk size in bytes for the statistics buffer (`scistat.c`).
pub const GMEMCHUNK: usize = 96;

/// Context help IDs from `calchelp.h`.
// PORT-REF: calc.exe:calchelp.h:CALC_STD_SIGN
pub const CALC_STD_SIGN: u32 = 80;
pub const CALC_C: u32 = 81;
pub const CALC_CE: u32 = 82;
pub const CALC_BACK: u32 = 83;
pub const CALC_SCI_STA: u32 = 84;
pub const CALC_STD_DECIMAL: u32 = 85;
pub const CALC_SCI_AND: u32 = 86;
pub const CALC_SCI_OR: u32 = 87;
pub const CALC_SCI_XOR: u32 = 88;
pub const CALC_SCI_LSH: u32 = 89;
pub const CALC_STD_SLASH: u32 = 90;
pub const CALC_STD_ASTERISK: u32 = 91;
pub const CALC_STD_PLUS: u32 = 92;
pub const CALC_STD_MINUS: u32 = 93;
pub const CALC_SCI_MOD: u32 = 94;
pub const CALC_SCI_XCARETY: u32 = 95;
pub const CALC_SCI_INT: u32 = 96;
pub const CALC_SCI_NOT: u32 = 97;
pub const CALC_SCI_SIN: u32 = 98;
pub const CALC_SCI_COS: u32 = 99;
pub const CALC_SCI_TAN: u32 = 100;
pub const CALC_SCI_LN: u32 = 101;
pub const CALC_SCI_LOG: u32 = 102;
pub const CALC_STD_SQRT: u32 = 103;
pub const CALC_SCI_XCARET2: u32 = 140;
pub const CALC_SCI_XCARET3: u32 = 104;
pub const CALC_SCI_FACTORIAL: u32 = 105;
pub const CALC_1X: u32 = 106;
pub const CALC_SCI_DMS: u32 = 107;
pub const CALC_STD_PERCENT: u32 = 108;
pub const CALC_SCI_FE: u32 = 109;
pub const CALC_SCI_PI: u32 = 110;
pub const CALC_STD_EQUAL: u32 = 111;
pub const CALC_MC: u32 = 112;
pub const CALC_MR: u32 = 113;
pub const CALC_MS: u32 = 114;
pub const CALC_MPLUS: u32 = 115;
pub const CALC_SCI_EXP: u32 = 116;
pub const CALC_SCI_AVE: u32 = 117;
pub const CALC_SCI_SUM: u32 = 118;
pub const CALC_SCI_S: u32 = 119;
pub const CALC_SCI_DAT: u32 = 120;
pub const CALC_SCI_OPENPAREN: u32 = 40;
pub const CALC_SCI_CLOSEPAREN: u32 = 41;
pub const CALC_STD_NUMBERS: u32 = 48;
pub const CALC_SCI_ABCDEF: u32 = 65;
pub const CALC_SCI_BIN: u32 = 121;
pub const CALC_SCI_OCT: u32 = 122;
pub const CALC_SCI_DEC: u32 = 123;
pub const CALC_SCI_HEX: u32 = 124;
pub const CALC_SCI_INV: u32 = 125;
pub const CALC_SCI_HYP: u32 = 126;
pub const CALC_SCI_DEG: u32 = 127;
pub const CALC_SCI_RAD: u32 = 128;
pub const CALC_SCI_GRAD: u32 = 129;
pub const CALC_SCI_OWORD: u32 = 19;
pub const CALC_SCI_QWORD: u32 = 20;
pub const CALC_SCI_DWORD: u32 = 21;
pub const CALC_SCI_WORD: u32 = 22;
pub const CALC_SCI_BYTE: u32 = 23;
pub const CALC_SCI_MEM: u32 = 130;
pub const CALC_SCI_PARENS: u32 = 131;
pub const CALC_STD_VALUE: u32 = 9;
pub const CALC_SCI_STATISTICS_VALUE: u32 = 401;
pub const CALC_SCI_RET: u32 = 402;
pub const CALC_SCI_LOAD: u32 = 403;
pub const CALC_SCI_CD: u32 = 404;
pub const CALC_SCI_CAD: u32 = 405;
pub const CALC_SCI_NUMBER: u32 = 406;

/// Help ID table matching `keys[]` in `scikeys.c` (indexed by `IDC_SIGN..=IDC_F`).
const KEY_HELP_IDS: [u32; 60] = [
    CALC_STD_SIGN,      // IDC_SIGN
    CALC_C,             // IDC_CLEAR
    CALC_CE,            // IDC_CENTR
    CALC_BACK,          // IDC_BACK
    CALC_SCI_STA,       // IDC_STAT
    CALC_STD_DECIMAL,   // IDC_PNT
    CALC_SCI_AND,       // IDC_AND
    CALC_SCI_OR,        // IDC_OR
    CALC_SCI_XOR,       // IDC_XOR
    CALC_SCI_LSH,       // IDC_LSHF
    CALC_STD_SLASH,     // IDC_DIV
    CALC_STD_ASTERISK,  // IDC_MUL
    CALC_STD_PLUS,      // IDC_ADD
    CALC_STD_MINUS,     // IDC_SUB
    CALC_SCI_MOD,       // IDC_MOD
    CALC_SCI_XCARETY,   // IDC_PWR
    CALC_SCI_INT,       // IDC_CHOP
    CALC_SCI_NOT,       // IDC_COM
    CALC_SCI_SIN,       // IDC_SIN
    CALC_SCI_COS,       // IDC_COS
    CALC_SCI_TAN,       // IDC_TAN
    CALC_SCI_LN,        // IDC_LN
    CALC_SCI_LOG,       // IDC_LOG
    CALC_STD_SQRT,      // IDC_SQRT
    CALC_SCI_XCARET2,   // IDC_SQR
    CALC_SCI_XCARET3,   // IDC_CUB
    CALC_SCI_FACTORIAL, // IDC_FAC
    CALC_1X,            // IDC_REC
    CALC_SCI_DMS,       // IDC_DMS
    CALC_STD_PERCENT,   // IDC_PERCENT
    CALC_SCI_FE,        // IDC_FE
    CALC_SCI_PI,        // IDC_PI
    CALC_STD_EQUAL,     // IDC_EQU
    CALC_MC,            // IDC_MCLEAR
    CALC_MR,            // IDC_RECALL
    CALC_MS,            // IDC_STORE
    CALC_MPLUS,         // IDC_MPLUS
    CALC_SCI_EXP,       // IDC_EXP
    CALC_SCI_AVE,       // IDC_AVE
    CALC_SCI_SUM,       // IDC_B_SUM
    CALC_SCI_S,         // IDC_DEV
    CALC_SCI_DAT,       // IDC_DATA
    CALC_SCI_OPENPAREN, // IDC_OPENP
    CALC_SCI_CLOSEPAREN,// IDC_CLOSEP
    CALC_STD_NUMBERS,   // IDC_0
    CALC_STD_NUMBERS,   // IDC_1
    CALC_STD_NUMBERS,   // IDC_2
    CALC_STD_NUMBERS,   // IDC_3
    CALC_STD_NUMBERS,   // IDC_4
    CALC_STD_NUMBERS,   // IDC_5
    CALC_STD_NUMBERS,   // IDC_6
    CALC_STD_NUMBERS,   // IDC_7
    CALC_STD_NUMBERS,   // IDC_8
    CALC_STD_NUMBERS,   // IDC_9
    CALC_SCI_ABCDEF,    // IDC_A
    CALC_SCI_ABCDEF,    // IDC_B
    CALC_SCI_ABCDEF,    // IDC_C
    CALC_SCI_ABCDEF,    // IDC_D
    CALC_SCI_ABCDEF,    // IDC_E
    CALC_SCI_ABCDEF,    // IDC_F
];

/// Look up the WinHelp topic ID for any calculator control (`scikeys.c:GetHelpID`).
// PORT-REF: calc.exe:scikeys.c:GetHelpID
pub fn get_help_id(id: u16) -> u32 {
    if is_valid_id(id) {
        return KEY_HELP_IDS[(id - IDC_SIGN) as usize];
    }
    match id {
        IDC_HEX => CALC_SCI_HEX,
        IDC_DEC => CALC_SCI_DEC,
        IDC_OCT => CALC_SCI_OCT,
        IDC_BIN => CALC_SCI_BIN,
        IDC_DEG => CALC_SCI_DEG,
        IDC_RAD => CALC_SCI_RAD,
        IDC_GRAD => CALC_SCI_GRAD,
        IDC_QWORD => CALC_SCI_QWORD,
        IDC_DWORD => CALC_SCI_DWORD,
        IDC_WORD => CALC_SCI_WORD,
        IDC_BYTE => CALC_SCI_BYTE,
        IDC_INV => CALC_SCI_INV,
        IDC_HYP => CALC_SCI_HYP,
        IDC_DISPLAY => CALC_STD_VALUE,
        IDC_MEMTEXT => CALC_SCI_MEM,
        IDC_PARTEXT => CALC_SCI_PARENS,
        _ => 0,
    }
}

/// Statistics box modeless dialog state (`scistat.c`).
#[derive(Debug, Clone)]
pub struct StatBoxState {
    pub open: bool,
    pub items: Vec<CalcNum>,
    pub list_strings: Vec<String>,
    pub selected_index: Option<usize>,
    pub capacity_bytes: usize,
    pub realloc_count: usize,
    pub focus_returned_to_main: bool,
    pub last_help_ctrl: Option<u32>,
    pub last_error: Option<String>,
    pub stat_keys_enabled: bool,
}

impl Default for StatBoxState {
    fn default() -> Self {
        Self::new()
    }
}

impl StatBoxState {
    pub fn new() -> Self {
        Self {
            open: false,
            items: Vec::new(),
            list_strings: Vec::new(),
            selected_index: None,
            capacity_bytes: 0,
            realloc_count: GMEMCHUNK / core::mem::size_of::<usize>().max(4),
            focus_returned_to_main: false,
            last_help_ctrl: None,
            last_error: None,
            stat_keys_enabled: false,
        }
    }

    /// Number of data points (`lStatNum` / `IDC_NUMTEXT`).
    pub fn count(&self) -> usize {
        self.items.len()
    }

    /// Help control table for the Statistics Box (`control[]` in `StatBoxProc`).
    pub fn stat_help_id(ctrl_id: u16) -> u32 {
        match ctrl_id {
            IDC_STATLIST => CALC_SCI_STATISTICS_VALUE,
            IDC_CAD => CALC_SCI_CAD,
            IDC_CD => CALC_SCI_CD,
            IDC_LOAD => CALC_SCI_LOAD,
            IDC_FOCUS => CALC_SCI_RET,
            IDC_NTEXT | IDC_NUMTEXT => CALC_SCI_NUMBER,
            _ => 0,
        }
    }
}

/// Enable or destroy the modeless Statistics Box (`scistat.c:SetStat`).
// PORT-REF: calc.exe:scistat.c:SetStat
pub fn set_stat(engine: &mut CalcEngine, stat: &mut StatBoxState, on_off: bool) {
    if on_off {
        stat.realloc_count = (GMEMCHUNK / core::mem::size_of::<usize>().max(4)).max(1);
        stat.open = true;
        stat.capacity_bytes = 0;
        stat.focus_returned_to_main = false;
        stat.stat_keys_enabled = true;
        engine.stat_open = true;
    } else {
        if stat.open {
            stat.items.clear();
            stat.list_strings.clear();
            stat.selected_index = None;
            stat.capacity_bytes = 0;
            stat.open = false;
        }
        stat.stat_keys_enabled = false;
        engine.stat_open = false;
        engine.stat_values.clear();
    }
}

/// Allocate statistics storage chunk or append a display string (`scistat.c:StatAlloc`).
// PORT-REF: calc.exe:scistat.c:StatAlloc
pub fn stat_alloc(stat: &mut StatBoxState, alloc_type: u16, cur_size: usize, display: &str) -> isize {
    if alloc_type == 1 {
        stat.capacity_bytes = cur_size.saturating_add(GMEMCHUNK);
        0
    } else {
        let idx = stat.list_strings.len();
        stat.list_strings.push(display.to_string());
        idx as isize
    }
}

/// Report out-of-memory error in the Statistics Box (`scistat.c:StatError`).
// PORT-REF: calc.exe:scistat.c:StatError
pub fn stat_error(engine: &mut CalcEngine, stat: &mut StatBoxState) {
    engine.beep_count = engine.beep_count.saturating_add(1);
    stat.last_error = Some(
        "Out of memory for statistics data. Clear some items and try again.".to_string(),
    );
}

/// Modeless Statistics Box dialog procedure (`scistat.c:StatBoxProc`).
/// Handles `WM_HELP`, `WM_CONTEXTMENU`, `WM_CLOSE`, `WM_DESTROY`, `WM_INITDIALOG`,
/// and `WM_COMMAND` (`IDC_LOAD` / `LBN_DBLCLK`, `IDC_FOCUS`/`IDC_RET`, `IDC_CD`, `IDC_CAD`).
// PORT-REF: calc.exe:scistat.c:StatBoxProc
pub fn stat_box_proc(
    engine: &mut CalcEngine,
    stat: &mut StatBoxState,
    msg: u32,
    w_param: usize,
    l_param: isize,
) -> bool {
    match msg {
        WM_HELP => {
            let ctrl_id = (l_param as u32 & 0xFFFF) as u16;
            stat.last_help_ctrl = Some(StatBoxState::stat_help_id(ctrl_id));
            true
        }
        WM_CONTEXTMENU => {
            let ctrl_id = (w_param as u32 & 0xFFFF) as u16;
            stat.last_help_ctrl = Some(StatBoxState::stat_help_id(ctrl_id));
            true
        }
        WM_CLOSE => {
            set_stat(engine, stat, false);
            true
        }
        WM_DESTROY => {
            stat.items.clear();
            stat.list_strings.clear();
            stat.selected_index = None;
            engine.stat_values.clear();
            true
        }
        WM_INITDIALOG => {
            stat.open = true;
            true
        }
        WM_COMMAND => {
            let cmd_id = (w_param & 0xFFFF) as u16;
            let notify_code = ((w_param >> 16) & 0xFFFF) as u16;

            if notify_code == LBN_DBLCLK || cmd_id == IDC_LOAD {
                if let Some(sel) = stat.selected_index {
                    if sel < stat.items.len() {
                        engine.ghno_num = stat.items[sel];
                    } else {
                        engine.beep_count = engine.beep_count.saturating_add(1);
                    }
                } else {
                    engine.beep_count = engine.beep_count.saturating_add(1);
                }
                engine.gb_record = false;
                engine.display_num();
                engine.n_temp_com = 32;
                return false;
            }

            match cmd_id {
                IDC_FOCUS => {
                    stat.focus_returned_to_main = true;
                    true
                }
                IDC_CD => {
                    let Some(sel) = stat.selected_index else {
                        engine.beep_count = engine.beep_count.saturating_add(1);
                        return false;
                    };
                    if stat.items.is_empty() || sel >= stat.items.len() {
                        engine.beep_count = engine.beep_count.saturating_add(1);
                        return false;
                    }
                    stat.list_strings.remove(sel);
                    stat.items.remove(sel);
                    if sel < engine.stat_values.len() {
                        engine.stat_values.remove(sel);
                    }
                    if stat.items.is_empty() {
                        stat.list_strings.clear();
                        stat.selected_index = None;
                        stat.capacity_bytes = 0;
                        return true;
                    }
                    let remaining = stat.list_strings.len();
                    let next_sel = if sel < remaining { sel } else { remaining - 1 };
                    stat.selected_index = Some(next_sel);

                    if stat.realloc_count > 0 && (stat.items.len() % stat.realloc_count) == 0 {
                        stat.capacity_bytes = stat.capacity_bytes.saturating_sub(GMEMCHUNK);
                    }
                    true
                }
                IDC_CAD => {
                    stat.list_strings.clear();
                    stat.items.clear();
                    stat.selected_index = None;
                    stat.capacity_bytes = 0;
                    engine.stat_values.clear();
                    true
                }
                _ => false,
            }
        }
        _ => false,
    }
}

/// Statistics computation routines (`scistat.c:StatFunctions`):
/// - `IDC_DATA`: push current number into the statistics list.
/// - `IDC_B_SUM` (`IDC_SUM`): sum of values, or sum of squares when `b_inv` is set.
/// - `IDC_AVE`: arithmetic mean, or mean of squares when `b_inv` is set; divides by zero if empty.
/// - `IDC_DEV`: sample standard deviation (divisor `n - 1`) when `!b_inv`, or population standard
///   deviation (divisor `n`) when `b_inv`; returns 0 when `n <= 1` or all values are identical.
// PORT-REF: calc.exe:scistat.c:StatFunctions
pub fn stat_functions(engine: &mut CalcEngine, stat: &mut StatBoxState, w_param: u16) {
    match w_param {
        IDC_DATA => {
            if stat.realloc_count > 0 && (stat.items.len() % stat.realloc_count) == 0 {
                let cur = stat.capacity_bytes;
                if stat_alloc(stat, 1, cur, "") != 0 {
                    stat_error(engine, stat);
                    return;
                }
            }
            let disp = if engine.gpsz_num.is_empty() {
                engine.display_trimmed().to_string()
            } else {
                engine.gpsz_num.clone()
            };
            let idx = stat_alloc(stat, 2, 0, &disp);
            if idx < 0 {
                stat_error(engine, stat);
                return;
            }
            stat.selected_index = Some(idx as usize);
            stat.items.push(engine.ghno_num);
            engine.stat_values.push(engine.ghno_num.as_f64());
        }
        IDC_AVE | IDC_B_SUM => {
            let n = stat.items.len();
            let mut acc = 0.0f64;
            for item in &stat.items {
                let v = item.as_f64();
                if engine.b_inv {
                    acc += v * v;
                } else {
                    acc += v;
                }
            }
            if w_param == IDC_AVE {
                if n == 0 {
                    display_error(engine, SCERR_DIVIDEZERO);
                    return;
                }
                acc /= n as f64;
            }
            engine.ghno_num = CalcNum::Float(acc);
            engine.gb_record = false;
            engine.display_num();
        }
        IDC_DEV => {
            let n = stat.items.len();
            if n <= 1 {
                engine.ghno_num = CalcNum::Float(0.0);
                engine.gb_record = false;
                engine.display_num();
                return;
            }
            let mut sum = 0.0f64;
            let mut sum_sq = 0.0f64;
            for item in &stat.items {
                let x = item.as_f64();
                sum += x;
                sum_sq += x * x;
            }
            let nf = n as f64;
            let ss = sum_sq - (sum * sum) / nf;
            let result = if ss <= 1e-15 {
                0.0
            } else {
                let denom = if engine.b_inv { nf } else { nf - 1.0 };
                (ss / denom).sqrt()
            };
            engine.ghno_num = CalcNum::Float(result);
            engine.gb_record = false;
            engine.display_num();
        }
        _ => {}
    }
}

/// Watchdog / timeout dialog state (`scidisp.c`).
#[derive(Debug, Clone)]
pub struct WatchDogState {
    pub exiting: bool,
    pub calc_running: bool,
    pub calc_done: bool,
    pub aborted: bool,
    pub cms_wait: u32,
    pub dlg_open: bool,
    pub dlg_pos: (i32, i32),
    pub dlg_result: Option<isize>,
    pub beep_count: u32,
}

impl Default for WatchDogState {
    fn default() -> Self {
        Self::new()
    }
}

impl WatchDogState {
    pub fn new() -> Self {
        Self {
            exiting: false,
            calc_running: false,
            calc_done: true,
            aborted: false,
            cms_wait: CMS_CALC_TIMEOUT,
            dlg_open: false,
            dlg_pos: (0, 0),
            dlg_result: None,
            beep_count: 0,
        }
    }
}

/// Timeout confirmation dialog procedure (`scidisp.c:TimeOutDlgProc`).
// PORT-REF: calc.exe:scidisp.c:TimeOutDlgProc
pub fn time_out_dlg_proc(
    wd: &mut WatchDogState,
    calc_left: i32,
    display_bottom: i32,
    msg: u32,
    w_param: usize,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            wd.dlg_open = true;
            wd.dlg_pos = (calc_left + 15, display_bottom + 40);
            true
        }
        WM_COMMAND => {
            let cmd = (w_param & 0xFFFF) as isize;
            wd.dlg_result = Some(cmd);
            wd.dlg_open = false;
            true
        }
        _ => false,
    }
}

/// Show the timeout dialog and return the user's choice (`scidisp.c:TimeOutMessageBox`).
// PORT-REF: calc.exe:scidisp.c:TimeOutMessageBox
pub fn time_out_message_box(
    wd: &mut WatchDogState,
    calc_left: i32,
    display_bottom: i32,
    user_choice: isize,
) -> isize {
    time_out_dlg_proc(wd, calc_left, display_bottom, WM_INITDIALOG, 0);
    time_out_dlg_proc(wd, calc_left, display_bottom, WM_COMMAND, user_choice as usize);
    wd.dlg_result.unwrap_or(IDCANCEL)
}

/// Single step of the background watchdog thread (`scidisp.c:WatchDogThread`).
/// Returns `true` if the calculation was aborted, `false` if waiting continues with doubled timeout.
// PORT-REF: calc.exe:scidisp.c:WatchDogThread
pub fn watch_dog_thread_step(
    wd: &mut WatchDogState,
    elapsed_ms: u32,
    user_choice: isize,
) -> bool {
    if wd.exiting || wd.calc_done || !wd.calc_running {
        return false;
    }
    if elapsed_ms < wd.cms_wait {
        return false;
    }
    wd.beep_count = wd.beep_count.saturating_add(1);
    let ret = time_out_message_box(wd, 0, 0, user_choice);
    if wd.exiting || ret == IDYES || ret == IDCANCEL {
        wd.aborted = true;
        true
    } else {
        wd.cms_wait = (wd.cms_wait.saturating_mul(2)).min(CMS_MAX_TIMEOUT);
        false
    }
}

/// Start or stop timing a potentially long calculation (`scidisp.c:TimeCalc`).
// PORT-REF: calc.exe:scidisp.c:TimeCalc
pub fn time_calc(engine: &mut CalcEngine, wd: &mut WatchDogState, start: bool) {
    if start {
        wd.aborted = false;
        wd.calc_done = false;
        wd.calc_running = true;
        wd.cms_wait = CMS_CALC_TIMEOUT;
    } else {
        wd.calc_done = true;
        wd.calc_running = false;
        if wd.dlg_open {
            time_out_dlg_proc(wd, 0, 0, WM_COMMAND, IDRETRY as usize);
        }
        if wd.aborted {
            display_error(engine, SCERR_ABORTED);
        }
    }
}

/// Tear down the watchdog state on application exit (`scidisp.c:KillTimeCalc`).
// PORT-REF: calc.exe:scidisp.c:KillTimeCalc
pub fn kill_time_calc(wd: &mut WatchDogState) {
    wd.exiting = true;
    wd.calc_done = true;
    wd.calc_running = false;
    wd.dlg_open = false;
}

/// Display an error string and enter error state (`scicomm.c:DisplayError`).
// PORT-REF: calc.exe:scicomm.c:DisplayError
pub fn display_error(engine: &mut CalcEngine, err_code: usize) {
    engine.display_error(err_code);
}

/// Recompute maximum integer digits and rational constants after base or precision change
/// (`scimath.c:BaseOrPrecisionChanged`).
// PORT-REF: calc.exe:scimath.c:BaseOrPrecisionChanged
pub fn base_or_precision_changed(engine: &mut CalcEngine) -> i32 {
    engine.update_max_int_digits();
    if engine.n_radix == 10 {
        engine.gc_int_digits
    } else {
        engine.gc_int_digits + 1
    }
}

/// Compute `10^x` in place (`scimath.c:NumObjAntiLog10`).
// PORT-REF: calc.exe:scimath.c:NumObjAntiLog10
pub fn num_obj_anti_log10(num: &mut CalcNum) {
    *num = CalcNum::Float(10.0_f64.powf(num.as_f64()));
}

fn angle_to_radians(val: f64, mode: AngleMode) -> f64 {
    match mode {
        AngleMode::Degrees => val * core::f64::consts::PI / 180.0,
        AngleMode::Radians => val,
        AngleMode::Grads => val * core::f64::consts::PI / 200.0,
    }
}

fn cvt_epsilon_to_zero(v: f64) -> f64 {
    if v.abs() < 1e-15 {
        0.0
    } else {
        v
    }
}

/// Compute `sin(x)` in the active angle mode (`scimath.c:NumObjSin`).
// PORT-REF: calc.exe:scimath.c:NumObjSin
pub fn num_obj_sin(num: &mut CalcNum, mode: AngleMode) {
    let r = angle_to_radians(num.as_f64(), mode);
    *num = CalcNum::Float(cvt_epsilon_to_zero(r.sin()));
}

/// Compute `cos(x)` in the active angle mode (`scimath.c:NumObjCos`).
// PORT-REF: calc.exe:scimath.c:NumObjCos
pub fn num_obj_cos(num: &mut CalcNum, mode: AngleMode) {
    let r = angle_to_radians(num.as_f64(), mode);
    *num = CalcNum::Float(cvt_epsilon_to_zero(r.cos()));
}

/// Compute `tan(x)` in the active angle mode (`scimath.c:NumObjTan`).
// PORT-REF: calc.exe:scimath.c:NumObjTan
pub fn num_obj_tan(num: &mut CalcNum, mode: AngleMode) {
    let r = angle_to_radians(num.as_f64(), mode);
    *num = CalcNum::Float(cvt_epsilon_to_zero(r.tan()));
}

/// Assign a signed integer to a `CalcNum` (`scimath.c:NumObjSetIntValue`).
// PORT-REF: calc.exe:scimath.c:NumObjSetIntValue
pub fn num_obj_set_int_value(num: &mut CalcNum, value: i64) {
    *num = CalcNum::Float(value as f64);
}

/// Format a `CalcNum` into a string in the given radix and format (`scimath.c:NumObjGetSzValue`).
// PORT-REF: calc.exe:scimath.c:NumObjGetSzValue
pub fn num_obj_get_sz_value(num: CalcNum, radix: i32, fmt: NumFmt) -> String {
    if radix != 10 {
        let bits = num.to_masked_u64(u64::MAX);
        return match radix {
            16 => format!("{:X}", bits),
            8 => format!("{:o}", bits),
            2 => format!("{:b}", bits),
            _ => format!("{}", bits),
        };
    }
    let v = num.as_f64();
    match fmt {
        NumFmt::Scientific => format!("{:e}", v),
        NumFmt::Float => {
            if v == 0.0 {
                "0.".to_string()
            } else if v.fract() == 0.0 && v.abs() < 1e15 {
                format!("{}.", v as i64)
            } else {
                format!("{}", v)
            }
        }
    }
}

/// Visible radio/checkbox UI state updated by `SetBox`, `SwitchModes`, `SetRadix`, `SetNumMode`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcModeUi {
    pub inv_checked: bool,
    pub hyp_checked: bool,
    pub active_radix_menu_id: u16,
    pub active_mode_id: u16,
    pub show_angle_buttons: bool,
    pub show_word_buttons: bool,
    pub wait_cursor_active: bool,
}

impl Default for CalcModeUi {
    fn default() -> Self {
        Self {
            inv_checked: false,
            hyp_checked: false,
            active_radix_menu_id: IDM_DEC,
            active_mode_id: IDM_DEG,
            show_angle_buttons: true,
            show_word_buttons: false,
            wait_cursor_active: false,
        }
    }
}

/// Check or uncheck the Inv / Hyp checkbox (`sciset.c:SetBox`).
// PORT-REF: calc.exe:sciset.c:SetBox
pub fn set_box(engine: &mut CalcEngine, ui: &mut CalcModeUi, id: u16, on_off: bool) {
    match id {
        IDC_INV => {
            engine.b_inv = on_off;
            ui.inv_checked = on_off;
        }
        IDC_HYP => {
            engine.b_hyp = on_off;
            ui.hyp_checked = on_off;
        }
        _ => {}
    }
}

/// Switch visible angle vs word-width radio button groups (`sciset.c:SwitchModes`).
// PORT-REF: calc.exe:sciset.c:SwitchModes
pub fn switch_modes(ui: &mut CalcModeUi, radix: i32, dec_mode: AngleMode, hex_mode: WordWidth) {
    if radix == 10 {
        ui.active_mode_id = IDM_DEG + (dec_mode as u16);
        ui.show_angle_buttons = true;
        ui.show_word_buttons = false;
    } else {
        ui.active_mode_id = IDM_QWORD + (hex_mode as u16);
        ui.show_angle_buttons = false;
        ui.show_word_buttons = true;
    }
}

/// Change radix and synchronize UI controls (`sciset.c:SetRadix`).
// PORT-REF: calc.exe:sciset.c:SetRadix
pub fn set_radix(engine: &mut CalcEngine, ui: &mut CalcModeUi, w_radix: u16) {
    let menu_id = match w_radix {
        2 | IDM_BIN => IDM_BIN,
        8 | IDM_OCT => IDM_OCT,
        16 | IDM_HEX => IDM_HEX,
        _ => IDM_DEC,
    };
    engine.set_radix(w_radix);
    ui.active_radix_menu_id = menu_id;
    switch_modes(ui, engine.n_radix, engine.n_dec_mode, engine.n_hex_mode);
    base_or_precision_changed(engine);
}

/// Set either angle mode (in decimal) or word bit width (in integer bases) (`SetNumMode`).
// PORT-REF: calc.exe:sciset.c:SwitchModes
pub fn set_num_mode(engine: &mut CalcEngine, ui: &mut CalcModeUi, mode_id: u16) {
    match mode_id {
        IDC_DEG | IDC_RAD | IDC_GRAD => {
            let idx = (mode_id - IDC_DEG) as usize;
            engine.n_dec_mode = AngleMode::from_index(idx);
            if engine.n_radix == 10 {
                ui.active_mode_id = mode_id;
            }
        }
        IDC_QWORD | IDC_DWORD | IDC_WORD | IDC_BYTE => {
            let idx = (mode_id - IDC_QWORD) as usize;
            engine.n_hex_mode = WordWidth::from_index(idx);
            engine.dw_word_bit_width = match engine.n_hex_mode {
                WordWidth::Qword => 64,
                WordWidth::Dword => 32,
                WordWidth::Word => 16,
                WordWidth::Byte => 8,
            };
            base_or_precision_changed(engine);
            if engine.n_radix != 10 {
                ui.active_mode_id = mode_id;
                let mask = CHOP_MASKS[engine.n_hex_mode as usize];
                let masked = engine.ghno_num.to_masked_u64(mask);
                engine.ghno_num = CalcNum::Int(masked);
                engine.display_num();
            }
        }
        _ => {}
    }
}

/// Toggle a single bit `bit_index` (0..bit_width) on the current integer value (`FlipTheBit`).
pub fn flip_the_bit(engine: &mut CalcEngine, bit_index: u32) -> bool {
    let width = engine.dw_word_bit_width.clamp(8, 64) as u32;
    if bit_index >= width {
        return false;
    }
    let mask = CHOP_MASKS[engine.n_hex_mode as usize];
    let cur = engine.ghno_num.to_masked_u64(mask);
    let flipped = (cur ^ (1u64 << bit_index)) & mask;
    engine.ghno_num = if engine.f_int_math() {
        CalcNum::Int(flipped)
    } else {
        CalcNum::Float(flipped as f64)
    };
    engine.gb_record = false;
    engine.display_num();
    true
}

/// Parse an unsigned decimal string to `i32` (`calc.c:TtoL`).
// PORT-REF: calc.exe:calc.c:TtoL
pub fn t_to_l(s: &str) -> i32 {
    let trimmed = s.trim_start();
    let (neg, rest) = if let Some(r) = trimmed.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = trimmed.strip_prefix('+') {
        (false, r)
    } else {
        (false, trimmed)
    };
    let mut val: i32 = 0;
    for ch in rest.chars() {
        if let Some(d) = ch.to_digit(10) {
            val = val.saturating_mul(10).saturating_add(d as i32);
        } else {
            break;
        }
    }
    if neg {
        val.saturating_neg()
    } else {
        val
    }
}

/// Window class registration metadata (`calc.c:InitializeWindowClass`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcWindowClass {
    pub class_name: &'static str,
    pub style: u32,
    pub icon_name: &'static str,
    pub registered: bool,
}

/// Register the `"SciCalc"` window class (`calc.c:InitializeWindowClass`).
// PORT-REF: calc.exe:calc.c:InitializeWindowClass
pub fn initialize_window_class(prev_instance: bool) -> CalcWindowClass {
    CalcWindowClass {
        class_name: "SciCalc",
        style: 0,
        icon_name: "SC",
        registered: !prev_instance || true,
    }
}

/// Initialize the calculator for a chosen view (`calc.c:InitSciCalc`).
// PORT-REF: calc.exe:calc.c:InitSciCalc
pub fn init_sci_calc(view: CalcView, use_sep: bool) -> (CalcEngine, CalcModeUi) {
    let mut engine = CalcEngine::with_view(view);
    engine.gb_use_sep = use_sep;
    let mut ui = CalcModeUi::default();
    switch_modes(&mut ui, engine.n_radix, engine.n_dec_mode, engine.n_hex_mode);
    engine.display_num();
    (engine, ui)
}

/// Update the decimal separator symbol in the input object (`input.c:CIO_vUpdateDecimalSymbol`).
// PORT-REF: calc.exe:input.c:CIO_vUpdateDecimalSymbol
pub fn cio_update_decimal_symbol(engine: &mut CalcEngine, new_dec_char: char) {
    engine.dec_char = new_dec_char;
    if engine.gb_record {
        engine.display_num();
    }
}

/// Toggle the wait cursor during long operations (`scicomm.c:SetWaitCursor`).
// PORT-REF: calc.exe:scicomm.c:SetWaitCursor
pub fn set_wait_cursor(ui: &mut CalcModeUi, wait: bool) {
    ui.wait_cursor_active = wait;
}

/// Set the calculator display text directly (`scicomm.c:SetDisplayText`).
// PORT-REF: calc.exe:scicomm.c:SetDisplayText
pub fn set_display_text(engine: &mut CalcEngine, text: &str) {
    engine.display_text = text.to_string();
}

/// Format an out-of-memory error message (`scimenu.c:MemErrorMessage`).
// PORT-REF: calc.exe:scimenu.c:MemErrorMessage
pub fn mem_error_message() -> &'static str {
    "Not enough memory to complete this operation."
}

/// Context-help popup menu dispatch (`sciproc.c:FireUpPopupMenu`).
/// Returns `true` when the user selects "What's This?" (`HELP_CONTEXTPOPUP`).
// PORT-REF: calc.exe:sciproc.c:FireUpPopupMenu
pub fn fire_up_popup_menu(selected_cmd: u32) -> bool {
    const HELP_CONTEXTPOPUP: u32 = 0x0008;
    selected_cmd == HELP_CONTEXTPOPUP
}

/// Convert an unsigned integer to decimal ASCII string (`unifunc.c:UToDecT`).
// PORT-REF: calc.exe:unifunc.c:UToDecT
pub fn u_to_dec_t(mut value: u32) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push((b'0' + (value % 10) as u8) as char);
        value /= 10;
        if value == 0 {
            break;
        }
    }
    digits.reverse();
    digits.into_iter().collect()
}

/// Parse a floating-point string (`unifunc.c:MyAtof`).
// PORT-REF: calc.exe:unifunc.c:MyAtof
pub fn my_atof(s: &str) -> f64 {
    s.trim().parse::<f64>().unwrap_or(0.0)
}

/// Format a floating-point value with `digits` significant digits (`unifunc.c:MyGcvt`).
// PORT-REF: calc.exe:unifunc.c:MyGcvt
pub fn my_gcvt(value: f64, digits: usize) -> String {
    let prec = digits.clamp(1, 17);
    let s = format!("{:.*}", prec, value);
    if s.contains('.') {
        let trimmed = s.trim_end_matches('0');
        trimmed.to_string()
    } else {
        s
    }
}

/// Debug assertion handler (`wassert.c:vAssert`).
/// Returns the formatted assertion message and chosen action (`IDABORT`, `IDRETRY`, or `IDIGNORE`).
// PORT-REF: calc.exe:wassert.c:vAssert
pub fn v_assert(expr: &str, file: &str, line: u32, reply: isize) -> (String, isize) {
    let msg = format!(
        "Assertion ({}) at line {}, file {} failed.\nPress Abort to quit the program, Retry to debug the program, or Ignore to continue.",
        expr, line, file
    );
    let action = match reply {
        IDABORT => IDABORT,
        IDRETRY => IDRETRY,
        _ => IDIGNORE,
    };
    (msg, action)
}

// ============================================================================
// Modern Windows 10/11 Calculator Extensions
// ============================================================================

/// A single recorded calculation in the Windows 10/11 History pane.
#[derive(Debug, Clone, PartialEq)]
pub struct HistoryEntry {
    pub id: u64,
    pub expression: String,
    pub result_text: String,
    pub result_value: CalcNum,
}

/// Calculation History list (Windows 10/11 Calculator, default max 20 entries).
#[derive(Debug, Clone)]
pub struct CalcHistory {
    entries: Vec<HistoryEntry>,
    max_entries: usize,
    next_id: u64,
}

impl Default for CalcHistory {
    fn default() -> Self {
        Self::new(20)
    }
}

impl CalcHistory {
    pub fn new(max_entries: usize) -> Self {
        Self {
            entries: Vec::new(),
            max_entries: max_entries.max(1),
            next_id: 1,
        }
    }

    pub fn push(&mut self, expression: impl Into<String>, result_text: impl Into<String>, value: CalcNum) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.entries.insert(
            0,
            HistoryEntry {
                id,
                expression: expression.into(),
                result_text: result_text.into(),
                result_value: value,
            },
        );
        if self.entries.len() > self.max_entries {
            self.entries.truncate(self.max_entries);
        }
        id
    }

    pub fn entries(&self) -> &[HistoryEntry] {
        &self.entries
    }

    pub fn recall_into(&self, index: usize, engine: &mut CalcEngine) -> bool {
        let Some(entry) = self.entries.get(index) else {
            return false;
        };
        engine.ghno_num = entry.result_value;
        engine.gb_record = false;
        engine.display_num();
        true
    }

    pub fn remove(&mut self, id: u64) -> bool {
        if let Some(pos) = self.entries.iter().position(|e| e.id == id) {
            self.entries.remove(pos);
            true
        } else {
            false
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

/// Proleptic Gregorian calendar date for Windows 10/11 Date Calculation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct CalendarDate {
    pub year: i32,
    pub month: u8,
    pub day: u8,
}

impl CalendarDate {
    pub fn new(year: i32, month: u8, day: u8) -> Option<Self> {
        if !(1..=12).contains(&month) {
            return None;
        }
        let max_day = days_in_month(year, month);
        if day < 1 || day > max_day {
            return None;
        }
        Some(Self { year, month, day })
    }

    /// Convert to days since 1970-01-01 (Howard Hinnant's civil-to-days algorithm).
    pub fn to_serial_days(self) -> i64 {
        let y = self.year as i64 - if self.month <= 2 { 1 } else { 0 };
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = (y - era * 400) as u64;
        let m = self.month as u64;
        let d = self.day as u64;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe as i64 - 719_468
    }

    /// Convert days since 1970-01-01 back to a `CalendarDate`.
    pub fn from_serial_days(z: i64) -> Self {
        let z = z + 719_468;
        let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
        let doe = (z - era * 146_097) as u64;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let y = yoe as i64 + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
        Self {
            year,
            month: m as u8,
            day: d as u8,
        }
    }
}

pub fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

pub fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Breakdown of the difference between two dates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DateDiffResult {
    pub years: u32,
    pub months: u32,
    pub weeks: u32,
    pub days: u32,
    pub total_days: i64,
}

/// Compute the difference between two calendar dates (order-independent for Y/M/W/D,
/// signed `total_days = to - from`).
pub fn date_difference(from: CalendarDate, to: CalendarDate) -> DateDiffResult {
    let total_days = to.to_serial_days() - from.to_serial_days();
    let (start, end) = if from <= to { (from, to) } else { (to, from) };

    let mut y = end.year - start.year;
    let mut m = end.month as i32 - start.month as i32;
    let mut d = end.day as i32 - start.day as i32;

    if d < 0 {
        m -= 1;
        let prev_month = if end.month == 1 { 12 } else { end.month - 1 };
        let prev_year = if end.month == 1 { end.year - 1 } else { end.year };
        let prev_days = days_in_month(prev_year, prev_month) as i32;
        d = end.day as i32 + (prev_days - (start.day as i32).min(prev_days));
    }
    if m < 0 {
        y -= 1;
        m += 12;
    }

    let weeks = (d / 7) as u32;
    let rem_days = (d % 7) as u32;

    DateDiffResult {
        years: y.max(0) as u32,
        months: m.max(0) as u32,
        weeks,
        days: rem_days,
        total_days,
    }
}

/// Add or subtract years, months, and days from a `CalendarDate`.
pub fn add_subtract_date(
    base: CalendarDate,
    add: bool,
    years: i32,
    months: i32,
    days: i64,
) -> CalendarDate {
    let sign = if add { 1 } else { -1 };
    let total_months = (base.year * 12 + (base.month as i32 - 1)) + sign * (years * 12 + months);
    let new_year = total_months.div_euclid(12);
    let new_month = (total_months.rem_euclid(12) + 1) as u8;
    let clamped_day = base.day.min(days_in_month(new_year, new_month));
    let shifted = CalendarDate {
        year: new_year,
        month: new_month,
        day: clamped_day,
    };
    CalendarDate::from_serial_days(shifted.to_serial_days() + (sign as i64) * days)
}

/// Length units for Windows 10/11 Unit Converter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LengthUnit {
    Nanometers,
    Microns,
    Millimeters,
    Centimeters,
    Meters,
    Kilometers,
    Inches,
    Feet,
    Yards,
    Miles,
    NauticalMiles,
}

impl LengthUnit {
    fn meters_per_unit(self) -> f64 {
        match self {
            Self::Nanometers => 1e-9,
            Self::Microns => 1e-6,
            Self::Millimeters => 1e-3,
            Self::Centimeters => 1e-2,
            Self::Meters => 1.0,
            Self::Kilometers => 1_000.0,
            Self::Inches => 0.0254,
            Self::Feet => 0.3048,
            Self::Yards => 0.9144,
            Self::Miles => 1_609.344,
            Self::NauticalMiles => 1_852.0,
        }
    }
}

pub fn convert_length(value: f64, from: LengthUnit, to: LengthUnit) -> f64 {
    value * from.meters_per_unit() / to.meters_per_unit()
}

/// Mass units for Windows 10/11 Unit Converter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MassUnit {
    Carats,
    Milligrams,
    Centigrams,
    Decigrams,
    Grams,
    Kilograms,
    MetricTonnes,
    Ounces,
    Pounds,
    Stone,
    ShortTons,
}

impl MassUnit {
    fn grams_per_unit(self) -> f64 {
        match self {
            Self::Carats => 0.2,
            Self::Milligrams => 1e-3,
            Self::Centigrams => 1e-2,
            Self::Decigrams => 0.1,
            Self::Grams => 1.0,
            Self::Kilograms => 1_000.0,
            Self::MetricTonnes => 1_000_000.0,
            Self::Ounces => 28.349_523_125,
            Self::Pounds => 453.592_37,
            Self::Stone => 6_350.293_18,
            Self::ShortTons => 907_184.74,
        }
    }
}

pub fn convert_mass(value: f64, from: MassUnit, to: MassUnit) -> f64 {
    value * from.grams_per_unit() / to.grams_per_unit()
}

/// Temperature units for Windows 10/11 Unit Converter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TemperatureUnit {
    Celsius,
    Fahrenheit,
    Kelvin,
}

pub fn convert_temperature(value: f64, from: TemperatureUnit, to: TemperatureUnit) -> f64 {
    if from == to {
        return value;
    }
    let celsius = match from {
        TemperatureUnit::Celsius => value,
        TemperatureUnit::Fahrenheit => (value - 32.0) * 5.0 / 9.0,
        TemperatureUnit::Kelvin => value - 273.15,
    };
    match to {
        TemperatureUnit::Celsius => celsius,
        TemperatureUnit::Fahrenheit => celsius * 9.0 / 5.0 + 32.0,
        TemperatureUnit::Kelvin => celsius + 273.15,
    }
}

/// Digital data storage units for Windows 10/11 Unit Converter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataUnit {
    Bits,
    Bytes,
    Kilobits,
    Kilobytes,
    Kibibytes,
    Megabits,
    Megabytes,
    Mebibytes,
    Gigabits,
    Gigabytes,
    Gibibytes,
    Terabits,
    Terabytes,
    Tebibytes,
}

impl DataUnit {
    fn bits_per_unit(self) -> f64 {
        match self {
            Self::Bits => 1.0,
            Self::Bytes => 8.0,
            Self::Kilobits => 1_000.0,
            Self::Kilobytes => 8_000.0,
            Self::Kibibytes => 8.0 * 1024.0,
            Self::Megabits => 1_000_000.0,
            Self::Megabytes => 8_000_000.0,
            Self::Mebibytes => 8.0 * 1024.0 * 1024.0,
            Self::Gigabits => 1_000_000_000.0,
            Self::Gigabytes => 8_000_000_000.0,
            Self::Gibibytes => 8.0 * 1024.0 * 1024.0 * 1024.0,
            Self::Terabits => 1_000_000_000_000.0,
            Self::Terabytes => 8_000_000_000_000.0,
            Self::Tebibytes => 8.0 * 1024.0 * 1024.0 * 1024.0 * 1024.0,
        }
    }
}

pub fn convert_data(value: f64, from: DataUnit, to: DataUnit) -> f64 {
    value * from.bits_per_unit() / to.bits_per_unit()
}
