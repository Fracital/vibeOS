#![forbid(unsafe_code)]

//! Print pipeline, Page Setup / Open / Save / Abort dialog hooks, registry/init helpers,
//! alert dialogs, and Windows 11 multi-tab `NotepadTabSession` with zoom and session restore.

use std::collections::BTreeMap;

use super::rc::{load_string, IDS_FOOTER, IDS_HEADER, IDS_UNTITLED};
use super::state::{
    decode_file_bytes, encode_file_bytes, format_date_time, merge_strings, p_file_in_path,
    NotepadState, NpFileType,
};

/// Dialog & window message constants for Notepad hooks and print dialogs.
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENU: u32 = 0x0116;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_HELP: u32 = 0x0053;
pub const WM_CONTEXTMENU: u32 = 0x007B;

/// Control IDs for Open/Save encoding combo box and Page Setup header/footer edits.
pub const IDC_FILETYPE: u16 = 257;
pub const IDC_ENCODING: u16 = 258;
pub const ID_HEADER: u16 = 30;
pub const ID_FOOTER: u16 = 31;
pub const ID_HEADER_LABEL: u16 = 32;
pub const ID_FOOTER_LABEL: u16 = 33;
pub const ID_FILENAME: u16 = 20;
pub const PT_LEN: usize = 40;

/// Page setup flags (`commdlg.h`).
pub const PSD_MARGINS: u32 = 0x0000_0002;
pub const PSD_INTHOUSANDTHSOFINCHES: u32 = 0x0000_0004;
pub const PSD_INHUNDREDTHSOFMILLIMETERS: u32 = 0x0000_0008;
pub const PSD_ENABLEPAGESETUPTEMPLATE: u32 = 0x0000_8000;
pub const PSD_ENABLEPAGESETUPHOOK: u32 = 0x0000_2000;

/// Common dialog error codes (`cderr.h`).
pub const CDERR_GENERALCODES: u32 = 0x0000;
pub const PDERR_PRINTERNOTFOUND: u32 = 0x100B;
pub const PDERR_NODEFAULTPRN: u32 = 0x1008;
pub const PDERR_DNDMMISMATCH: u32 = 0x1009;
pub const FNERR_INVALIDFILENAME: u32 = 0x3002;
pub const FNERR_BUFFERTOOSMALL: u32 = 0x3003;

/// Margins rectangle (in thousandths of inches or hundredths of mm).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageMargins {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// Page setup dialog state (`g_PageSetupDlg` + `chPageText` in `notepad.c`/`npprint.c`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageSetupState {
    pub flags: u32,
    pub margins: PageMargins,
    pub header: String,
    pub footer: String,
    pub temp_header: String,
    pub temp_footer: String,
    pub has_dev_mode: bool,
    pub has_dev_names: bool,
    pub help_requested_for: Option<u16>,
}

impl Default for PageSetupState {
    fn default() -> Self {
        Self {
            flags: PSD_MARGINS | PSD_ENABLEPAGESETUPHOOK | PSD_ENABLEPAGESETUPTEMPLATE,
            margins: PageMargins {
                left: 750,
                top: 1000,
                right: 750,
                bottom: 1000,
            },
            header: load_string(IDS_HEADER).to_string(),
            footer: load_string(IDS_FOOTER).to_string(),
            temp_header: String::new(),
            temp_footer: String::new(),
            has_dev_mode: false,
            has_dev_names: false,
            help_requested_for: None,
        }
    }
}

/// File Open / Save As dialog hook state (`NpOpenDialogHookProc`, `NpSaveDialogHookProc`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDialogHookState {
    pub combo_items: Vec<&'static str>,
    pub selected_encoding: NpFileType,
    pub help_handled: bool,
}

impl Default for FileDialogHookState {
    fn default() -> Self {
        Self {
            combo_items: Vec::new(),
            selected_encoding: NpFileType::FtAnsi,
            help_handled: false,
        }
    }
}

/// Common dialog hook procedure for Save As encoding selection (`notepad.c:NpSaveDialogHookProc`).
// PORT-REF: notepad.exe:notepad.c:NpSaveDialogHookProc
pub fn np_save_dialog_hook_proc(
    hook: &mut FileDialogHookState,
    opened_as: NpFileType,
    msg: u32,
    w_param: usize,
    l_param: isize,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            hook.combo_items = vec!["ANSI", "Unicode", "Unicode big endian", "UTF-8"];
            hook.selected_encoding = match opened_as {
                NpFileType::FtUnicode => NpFileType::FtUnicode,
                NpFileType::FtUnicodeBe => NpFileType::FtUnicodeBe,
                NpFileType::FtUtf8 => NpFileType::FtUtf8,
                _ => NpFileType::FtAnsi,
            };
            false
        }
        WM_COMMAND => {
            hook.selected_encoding = match w_param & 0xFFFF {
                1 => NpFileType::FtUnicode,
                2 => NpFileType::FtUnicodeBe,
                3 => NpFileType::FtUtf8,
                _ => NpFileType::FtAnsi,
            };
            false
        }
        WM_HELP | WM_CONTEXTMENU => {
            let ctrl_id = (l_param as u32 & 0xFFFF) as u16;
            if ctrl_id == IDC_FILETYPE || ctrl_id == IDC_ENCODING {
                hook.help_handled = true;
                true
            } else {
                false
            }
        }
        _ => false,
    }
}

/// Common dialog hook procedure for Open encoding selection (`notepad.c:NpOpenDialogHookProc`).
// PORT-REF: notepad.exe:notepad.c:NpOpenDialogHookProc
pub fn np_open_dialog_hook_proc(
    hook: &mut FileDialogHookState,
    default_encoding: NpFileType,
    msg: u32,
    w_param: usize,
    l_param: isize,
) -> bool {
    np_save_dialog_hook_proc(hook, default_encoding, msg, w_param, l_param)
}

/// Page Setup hook procedure (`npprint.c:PageSetupHookProc`).
// PORT-REF: notepad.exe:npprint.c:PageSetupHookProc
pub fn page_setup_hook_proc(
    ps: &mut PageSetupState,
    msg: u32,
    _w_param: usize,
    l_param: isize,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            ps.temp_header = ps.header.chars().take(PT_LEN - 1).collect();
            ps.temp_footer = ps.footer.chars().take(PT_LEN - 1).collect();
            true
        }
        WM_DESTROY => {
            ps.header = ps.temp_header.chars().take(PT_LEN - 1).collect();
            ps.footer = ps.temp_footer.chars().take(PT_LEN - 1).collect();
            false
        }
        WM_HELP | WM_CONTEXTMENU => {
            let ctrl_id = (l_param as u32 & 0xFFFF) as u16;
            if (ID_HEADER..=ID_FOOTER_LABEL).contains(&ctrl_id) {
                ps.help_requested_for = Some(ctrl_id);
                true
            } else {
                false
            }
        }
        _ => false,
    }
}

/// Printing abort dialog state (`npprint.c`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintAbortState {
    pub aborted: bool,
    pub dlg_open: bool,
    pub display_filename: String,
    pub close_menu_grayed: bool,
}

impl Default for PrintAbortState {
    fn default() -> Self {
        Self {
            aborted: false,
            dlg_open: false,
            display_filename: String::new(),
            close_menu_grayed: false,
        }
    }
}

/// Destroy the print abort dialog (`npprint.c:DestroyAbortWnd`).
// PORT-REF: notepad.exe:npprint.c:DestroyAbortWnd
pub fn destroy_abort_wnd(abort: &mut PrintAbortState) {
    abort.dlg_open = false;
}

/// Print abort callback polled by GDI between bands (`npprint.c:AbortProc`).
// PORT-REF: notepad.exe:npprint.c:AbortProc
pub fn abort_proc(abort: &PrintAbortState) -> bool {
    !abort.aborted
}

/// Modeless Print Abort dialog procedure (`npprint.c:AbortDlgProc`).
// PORT-REF: notepad.exe:npprint.c:AbortDlgProc
pub fn abort_dlg_proc(
    abort: &mut PrintAbortState,
    state: &NotepadState,
    msg: u32,
    _w_param: usize,
    _l_param: isize,
) -> bool {
    match msg {
        WM_COMMAND => {
            abort.aborted = true;
            destroy_abort_wnd(abort);
            true
        }
        WM_INITDIALOG => {
            abort.dlg_open = true;
            abort.display_filename = if state.untitled {
                load_string(IDS_UNTITLED).to_string()
            } else {
                p_file_in_path(&state.file_name).to_string()
            };
            true
        }
        WM_INITMENU => {
            abort.close_menu_grayed = true;
            true
        }
        _ => false,
    }
}

/// Translated header or footer split into left, center, and right aligned segments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranslatedHeaderFooter {
    pub left: String,
    pub center: String,
    pub right: String,
}

/// Translate Notepad header/footer escape tokens (`npprint.c:TranslateString`):
/// - `&&`: literal `&`
/// - `&f` / `&F`: current file name (no path) or `"Untitled"`
/// - `&p` / `&P`: current page number; `&p+N` adds offset `N`
/// - `&d` / `&D`: formatted date
/// - `&t` / `&T`: formatted time
/// - `&l` / `&L`, `&c` / `&C`, `&r` / `&R`: switch active alignment (starts at Center)
// PORT-REF: notepad.exe:npprint.c:TranslateString
pub fn translate_string(
    src: &str,
    filename: &str,
    untitled: bool,
    page_num: u32,
    formatted_date: &str,
    formatted_time: &str,
) -> TranslatedHeaderFooter {
    const LEFT: usize = 0;
    const CENTER: usize = 1;
    const RIGHT: usize = 2;

    let mut buckets = [String::new(), String::new(), String::new()];
    let mut align = CENTER;
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        if chars[i] != '&' {
            buckets[align].push(chars[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= chars.len() {
            break;
        }
        let code = chars[i];
        match code {
            '&' => {
                buckets[align].push('&');
                i += 1;
            }
            'f' | 'F' => {
                let title = if untitled || filename.is_empty() {
                    load_string(IDS_UNTITLED)
                } else {
                    p_file_in_path(filename)
                };
                buckets[align].push_str(title);
                i += 1;
            }
            'p' | 'P' => {
                i += 1;
                let mut offset: u32 = 0;
                if i < chars.len() && chars[i] == '+' {
                    i += 1;
                    while i < chars.len() && chars[i].is_ascii_digit() {
                        offset = offset
                            .saturating_mul(10)
                            .saturating_add((chars[i] as u32) - ('0' as u32));
                        i += 1;
                    }
                }
                buckets[align].push_str(&(page_num.saturating_add(offset)).to_string());
            }
            't' | 'T' => {
                buckets[align].push_str(formatted_time);
                i += 1;
            }
            'd' | 'D' => {
                buckets[align].push_str(formatted_date);
                i += 1;
            }
            'l' | 'L' => {
                align = LEFT;
                i += 1;
            }
            'c' | 'C' => {
                align = CENTER;
                i += 1;
            }
            'r' | 'R' => {
                align = RIGHT;
                i += 1;
            }
            other => {
                buckets[align].push(other);
                i += 1;
            }
        }
    }

    let [left, center, right] = buckets;
    TranslatedHeaderFooter {
        left,
        center,
        right,
    }
}

/// Printer device metrics (`npprint.c:GetResolutions`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PrinterMetrics {
    pub x_print_res: i32,
    pub y_print_res: i32,
    pub x_pix_inch: i32,
    pub y_pix_inch: i32,
    pub char_height: i32,
}

impl Default for PrinterMetrics {
    fn default() -> Self {
        Self {
            x_print_res: 2550,
            y_print_res: 3300,
            x_pix_inch: 300,
            y_pix_inch: 300,
            char_height: 48,
        }
    }
}

/// Rendered page emitted by `PrintIt` / `NpPrintGivenDC`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintedPage {
    pub page_number: u32,
    pub header: TranslatedHeaderFooter,
    pub footer: TranslatedHeaderFooter,
    pub body_lines: Vec<String>,
}

/// Query printer resolutions (`npprint.c:GetResolutions`).
// PORT-REF: notepad.exe:npprint.c:GetResolutions
pub fn get_resolutions(dpi_x: i32, dpi_y: i32, width_px: i32, height_px: i32) -> PrinterMetrics {
    PrinterMetrics {
        x_print_res: width_px.max(1),
        y_print_res: height_px.max(1),
        x_pix_inch: dpi_x.max(72),
        y_pix_inch: dpi_y.max(72),
        char_height: (dpi_y.max(72) / 6).max(12),
    }
}

/// Format and emit header or footer for a page (`npprint.c:PrintHeaderFooter`).
// PORT-REF: notepad.exe:npprint.c:PrintHeaderFooter
pub fn print_header_footer(
    template: &str,
    state: &NotepadState,
    page_num: u32,
    date_str: &str,
    time_str: &str,
) -> Option<TranslatedHeaderFooter> {
    if template.is_empty() {
        return None;
    }
    Some(translate_string(
        template,
        &state.file_name,
        state.untitled,
        page_num,
        date_str,
        time_str,
    ))
}

/// Fetch the next slice of document text for printing (`npprint.c:GetMoreText`).
// PORT-REF: notepad.exe:npprint.c:GetMoreText
pub fn get_more_text<'a>(full_text: &'a str, offset: usize, chunk_chars: usize) -> (&'a str, usize) {
    let mut iter = full_text.char_indices().skip(offset);
    let Some((start_byte, _)) = iter.next() else {
        return ("", offset);
    };
    let mut consumed = 1usize;
    let mut end_byte = full_text.len();
    for (byte_idx, _) in iter {
        if consumed >= chunk_chars {
            end_byte = byte_idx;
            break;
        }
        consumed += 1;
    }
    (&full_text[start_byte..end_byte], offset + consumed)
}

/// Convert page setup margins to printable pixel bounds (`npprint.c:ShowMargins`).
// PORT-REF: notepad.exe:npprint.c:ShowMargins
pub fn show_margins(ps: &PageSetupState, metrics: PrinterMetrics) -> PageMargins {
    let is_metric = (ps.flags & PSD_INHUNDREDTHSOFMILLIMETERS) != 0;
    let scale = |val: i32, dpi: i32| -> i32 {
        if is_metric {
            ((val as i64 * dpi as i64) / 2540) as i32
        } else {
            ((val as i64 * dpi as i64) / 1000) as i32
        }
    };
    PageMargins {
        left: scale(ps.margins.left, metrics.x_pix_inch),
        top: scale(ps.margins.top, metrics.y_pix_inch),
        right: scale(ps.margins.right, metrics.x_pix_inch),
        bottom: scale(ps.margins.bottom, metrics.y_pix_inch),
    }
}

/// Compute printer font height in device units from point size (`npprint.c:PrintLogFont`).
// PORT-REF: notepad.exe:npprint.c:PrintLogFont
pub fn print_log_font(point_size_tenths: i32, metrics: PrinterMetrics) -> i32 {
    -((point_size_tenths.max(10) * metrics.y_pix_inch) / 720)
}

/// Printer device context descriptor (`GetPrinterDC`, `GetNonDefPrinterDC`, `GetPrinterDCviaDialog`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrinterDc {
    pub printer_name: String,
    pub metrics: PrinterMetrics,
}

/// Acquire default printer DC (`npprint.c:GetPrinterDC`).
// PORT-REF: notepad.exe:npprint.c:GetPrinterDC
pub fn get_printer_dc(default_printer: &str) -> Option<PrinterDc> {
    if default_printer.is_empty() {
        return None;
    }
    Some(PrinterDc {
        printer_name: default_printer.to_string(),
        metrics: PrinterMetrics::default(),
    })
}

/// Acquire a named non-default printer DC (`npprint.c:GetNonDefPrinterDC`).
// PORT-REF: notepad.exe:npprint.c:GetNonDefPrinterDC
pub fn get_non_def_printer_dc(printer_name: &str) -> Option<PrinterDc> {
    if printer_name.trim().is_empty() {
        return None;
    }
    Some(PrinterDc {
        printer_name: printer_name.trim().to_string(),
        metrics: PrinterMetrics::default(),
    })
}

/// Acquire printer DC via Print common dialog (`npprint.c:GetPrinterDCviaDialog`).
// PORT-REF: notepad.exe:npprint.c:GetPrinterDCviaDialog
pub fn get_printer_dc_via_dialog(chosen_printer: Option<&str>) -> Option<PrinterDc> {
    chosen_printer.and_then(get_non_def_printer_dc)
}

/// Paginate and print document onto a given `PrinterDc` (`npprint.c:NpPrintGivenDC`).
// PORT-REF: notepad.exe:npprint.c:NpPrintGivenDC
pub fn np_print_given_dc(
    state: &NotepadState,
    ps: &PageSetupState,
    dc: &PrinterDc,
    abort: &mut PrintAbortState,
    date_str: &str,
    time_str: &str,
) -> Vec<PrintedPage> {
    abort_dlg_proc(abort, state, WM_INITDIALOG, 0, 0);
    let margins = show_margins(ps, dc.metrics);
    let printable_h = (dc.metrics.y_print_res - margins.top - margins.bottom).max(dc.metrics.char_height);
    let lines_per_page = ((printable_h / dc.metrics.char_height.max(1)) as usize).max(1);

    let all_lines: Vec<String> = if state.text.is_empty() {
        vec![String::new()]
    } else {
        state.text.lines().map(|l| l.to_string()).collect()
    };

    let mut pages = Vec::new();
    let mut page_num = 1u32;
    for chunk in all_lines.chunks(lines_per_page) {
        if !abort_proc(abort) {
            break;
        }
        let header = print_header_footer(&ps.header, state, page_num, date_str, time_str)
            .unwrap_or(TranslatedHeaderFooter {
                left: String::new(),
                center: String::new(),
                right: String::new(),
            });
        let footer = print_header_footer(&ps.footer, state, page_num, date_str, time_str)
            .unwrap_or(TranslatedHeaderFooter {
                left: String::new(),
                center: String::new(),
                right: String::new(),
            });
        pages.push(PrintedPage {
            page_number: page_num,
            header,
            footer,
            body_lines: chunk.to_vec(),
        });
        page_num += 1;
    }
    destroy_abort_wnd(abort);
    pages
}

/// Print the active document (`npprint.c:NpPrint`).
// PORT-REF: notepad.exe:npprint.c:NpPrint
pub fn np_print(
    state: &NotepadState,
    ps: &PageSetupState,
    printer_name: Option<&str>,
    date_str: &str,
    time_str: &str,
) -> Result<Vec<PrintedPage>, &'static str> {
    let dc = match printer_name {
        Some(name) => get_non_def_printer_dc(name),
        None => get_printer_dc("Default Printer"),
    }
    .ok_or("Cannot find printer.")?;
    let mut abort = PrintAbortState::default();
    Ok(np_print_given_dc(state, ps, &dc, &mut abort, date_str, time_str))
}

/// Command-line `/p` or `/pt` print entry point (`npprint.c:PrintIt`).
// PORT-REF: notepad.exe:npprint.c:PrintIt
pub fn print_it(
    state: &NotepadState,
    ps: &PageSetupState,
    explicit_printer: Option<&str>,
    date_str: &str,
    time_str: &str,
) -> Result<Vec<PrintedPage>, &'static str> {
    np_print(state, ps, explicit_printer, date_str, time_str)
}

/// Format current date and time string (`npdate.c:InsertDateTime` / `GetDateTime`).
// PORT-REF: notepad.exe:npdate.c:InsertDateTime
pub fn get_date_time(
    hour24: u8,
    minute: u8,
    month: u8,
    day: u8,
    year: u16,
    crlf: bool,
    rtl_reading: Option<bool>,
) -> String {
    let mut out = String::new();
    if let Some(is_rtl) = rtl_reading {
        out.push(if is_rtl { '\u{200F}' } else { '\u{200E}' });
    }
    if crlf {
        out.push_str("\r\n");
    }
    out.push_str(&format_date_time(hour24, minute, month, day, year));
    if crlf {
        out.push_str("\r\n");
    }
    out
}

/// Populate default English or metric margins (`notepad.c:SetPageSetupDefaults`).
// PORT-REF: notepad.exe:notepad.c:SetPageSetupDefaults
pub fn set_page_setup_defaults(ps: &mut PageSetupState, english_measure: bool) {
    ps.flags = PSD_MARGINS | PSD_ENABLEPAGESETUPHOOK | PSD_ENABLEPAGESETUPTEMPLATE;
    if english_measure {
        ps.flags |= PSD_INTHOUSANDTHSOFINCHES;
        ps.margins = PageMargins {
            left: 750,
            top: 1000,
            right: 750,
            bottom: 1000,
        };
    } else {
        ps.flags |= PSD_INHUNDREDTHSOFMILLIMETERS;
        ps.margins = PageMargins {
            left: 2000,
            top: 2500,
            right: 2000,
            bottom: 2500,
        };
    }
}

/// Release DEVMODE / DEVNAMES handles (`notepad.c:FreeGlobal`).
// PORT-REF: notepad.exe:notepad.c:FreeGlobal
pub fn free_global(ps: &mut PageSetupState) {
    ps.has_dev_mode = false;
    ps.has_dev_names = false;
}

/// Format a font descriptor for the edit control (`notepad.c:DisplayFont`).
// PORT-REF: notepad.exe:notepad.c:DisplayFont
pub fn display_font(face_name: &str, point_size: u16, bold: bool, italic: bool) -> String {
    format!(
        "{} {}pt{}{}",
        face_name,
        point_size,
        if bold { " Bold" } else { "" },
        if italic { " Italic" } else { "" }
    )
}

/// Open a file dropped onto the Notepad window (`notepad.c:FileDragOpen`).
// PORT-REF: notepad.exe:notepad.c:FileDragOpen
pub fn file_drag_open(
    state: &mut NotepadState,
    path: &str,
    bytes: &[u8],
    now_str: &str,
) -> NpFileType {
    state.load_bytes(path, bytes, NpFileType::FtUnknown, now_str);
    state.opened_as
}

/// Handle `WM_DROPFILES` by opening the first dropped file (`notepad.c:doDrop`).
// PORT-REF: notepad.exe:notepad.c:doDrop
pub fn do_drop(
    state: &mut NotepadState,
    dropped_files: &[(&str, &[u8])],
    now_str: &str,
) -> Option<NpFileType> {
    let (path, bytes) = dropped_files.first()?;
    Some(file_drag_open(state, path, bytes, now_str))
}

/// Advance past the executable name in a Win32 command line (`notepad.c:SkipProgramName`).
// PORT-REF: notepad.exe:notepad.c:SkipProgramName
pub fn skip_program_name(cmd_line: &str) -> &str {
    let trimmed = cmd_line.trim_start();
    if let Some(after_quote) = trimmed.strip_prefix('"') {
        if let Some(end_quote) = after_quote.find('"') {
            return after_quote[end_quote + 1..].trim_start();
        }
        return "";
    }
    match trimmed.find(|c: char| c.is_ascii_whitespace()) {
        Some(idx) => trimmed[idx..].trim_start(),
        None => "",
    }
}

/// Caret accessibility event hook (`notepad.c:WinEventFunc`).
// PORT-REF: notepad.exe:notepad.c:WinEventFunc
pub fn win_event_func(state: &mut NotepadState) {
    state.update_status_bar(false);
}

/// Handle `WM_WININICHANGE` locale/printer refresh (`notepad.c:NpWinIniChange`).
// PORT-REF: notepad.exe:notepad.c:NpWinIniChange
pub fn np_win_ini_change(ps: &mut PageSetupState, english_measure: bool) {
    set_page_setup_defaults(ps, english_measure);
}

/// Format an alert dialog caption and message (`notepad.c:AlertBox`).
// PORT-REF: notepad.exe:notepad.c:AlertBox
pub fn alert_box(caption: &str, text1: &str, text2: Option<&str>) -> (String, String) {
    let body = merge_strings(text1, text2);
    (caption.to_string(), body)
}

/// Map `CommDlgExtendedError()` code to a diagnostic message (`notepad.c:SignalCommDlgError`).
// PORT-REF: notepad.exe:notepad.c:SignalCommDlgError
pub fn signal_comm_dlg_error(cd_err: u32) -> Option<&'static str> {
    match cd_err {
        0 => None,
        PDERR_PRINTERNOTFOUND | PDERR_NODEFAULTPRN => Some("Cannot find default printer."),
        PDERR_DNDMMISMATCH => Some("Printer device mode mismatch."),
        FNERR_INVALIDFILENAME => Some("The file name is not valid."),
        FNERR_BUFFERTOOSMALL => Some("The file name buffer is too small."),
        _ => Some("A common dialog error occurred."),
    }
}

/// Show or hide the status bar while respecting Word Wrap (`ShowHideStatusBar`).
// PORT-REF: notepad.exe:notepad.c:NPCommand
pub fn show_hide_status_bar(state: &mut NotepadState, show: bool) -> bool {
    if state.word_wrap {
        state.status_bar = false;
        return false;
    }
    state.status_bar = show;
    if show {
        state.update_status_bar(true);
    }
    state.status_bar
}

/// Convert UTF-8/Unicode text to ANSI bytes for writing (`npfile.c:AnsiWriteFile`).
// PORT-REF: notepad.exe:npfile.c:AnsiWriteFile
pub fn ansi_write_file(text: &str, default_char: u8) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(text.len());
    let mut used_default = false;
    for ch in text.chars() {
        let cp = ch as u32;
        if cp <= 0xFF {
            out.push(cp as u8);
        } else {
            out.push(default_char);
            used_default = true;
        }
    }
    (out, used_default)
}

/// Saved selection around soft-EOL strip/restore (`npfile.c:ClearFmt`, `RestoreFmt`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SavedEditFmt {
    pub sel_start: usize,
    pub sel_end: usize,
    pub soft_eols_removed: bool,
}

/// Remove soft EOLs before saving in Word Wrap mode (`npfile.c:ClearFmt`).
// PORT-REF: notepad.exe:npfile.c:ClearFmt
pub fn clear_fmt(state: &mut NotepadState) -> SavedEditFmt {
    let saved = SavedEditFmt {
        sel_start: state.sel_start,
        sel_end: state.sel_end,
        soft_eols_removed: state.word_wrap,
    };
    if state.word_wrap {
        state.set_selection(0, 0);
    }
    saved
}

/// Restore soft EOLs and selection after saving (`npfile.c:RestoreFmt`).
// PORT-REF: notepad.exe:npfile.c:RestoreFmt
pub fn restore_fmt(state: &mut NotepadState, saved: SavedEditFmt) {
    if state.word_wrap && saved.soft_eols_removed {
        state.set_selection(saved.sel_start, saved.sel_end);
    }
}

/// Format a Win32 file open/save failure message (`npfile.c:AlertUser_FileFail`).
// PORT-REF: notepad.exe:npfile.c:AlertUser_FileFail
pub fn alert_user_file_fail(filename: &str, error_detail: &str) -> String {
    format!("{}\n{}", filename, error_detail)
}

/// Load raw file bytes into `NotepadState` (`npfile.c:LoadFile`).
// PORT-REF: notepad.exe:npfile.c:LoadFile
pub fn load_file(
    state: &mut NotepadState,
    filename: &str,
    bytes: &[u8],
    encoding: NpFileType,
    now_str: &str,
) -> NpFileType {
    let (decoded, detected) = decode_file_bytes(bytes, encoding);
    state.text = decoded;
    state.file_name = filename.to_string();
    state.untitled = false;
    state.opened_as = detected;
    state.save_as = detected;
    state.modified = false;
    state.set_selection(0, 0);
    state.set_title(filename);
    if state.text.starts_with(".LOG") {
        let end = state.char_len();
        state.set_selection(end, end);
        state.insert_date_time(true, now_str);
    }
    state.update_status_bar(true);
    detected
}

/// Save `NotepadState` into encoded bytes (`npfile.c:SaveFile`).
// PORT-REF: notepad.exe:npfile.c:SaveFile
pub fn save_file(state: &mut NotepadState, filename: &str, encoding: NpFileType) -> Vec<u8> {
    let saved = clear_fmt(state);
    let bytes = encode_file_bytes(&state.text, encoding);
    restore_fmt(state, saved);
    state.file_name = filename.to_string();
    state.untitled = false;
    state.opened_as = encoding;
    state.save_as = encoding;
    state.modified = false;
    state.set_title(filename);
    bytes
}

/// Recreate the edit control when toggling Word Wrap (`npmisc.c:NpReCreate`).
// PORT-REF: notepad.exe:npmisc.c:NpReCreate
pub fn np_recreate(state: &mut NotepadState, new_word_wrap: bool) {
    let saved_sel = (state.sel_start, state.sel_end);
    state.word_wrap = new_word_wrap;
    state.set_selection(saved_sel.0, saved_sel.1);
}

/// In-memory registry store for `HKCU\Software\Microsoft\Notepad` (`npinit.c`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NotepadRegistry {
    pub ints: BTreeMap<String, i32>,
    pub strings: BTreeMap<String, String>,
}

/// Write an integer value to the Notepad registry key (`npinit.c:RegWriteInt`).
// PORT-REF: notepad.exe:npinit.c:RegWriteInt
pub fn reg_write_int(reg: &mut NotepadRegistry, key: &str, value: i32) {
    reg.ints.insert(key.to_string(), value);
}

/// Write a string value to the Notepad registry key (`npinit.c:RegWriteString`).
// PORT-REF: notepad.exe:npinit.c:RegWriteString
pub fn reg_write_string(reg: &mut NotepadRegistry, key: &str, value: &str) {
    reg.strings.insert(key.to_string(), value.to_string());
}

/// Read an integer value with default (`npinit.c:RegGetInt`).
// PORT-REF: notepad.exe:npinit.c:RegGetInt
pub fn reg_get_int(reg: &NotepadRegistry, key: &str, default: i32) -> i32 {
    reg.ints.get(key).copied().unwrap_or(default)
}

/// Read a string value with default (`npinit.c:RegGetString`).
// PORT-REF: notepad.exe:npinit.c:RegGetString
pub fn reg_get_string(reg: &NotepadRegistry, key: &str, default: &str) -> String {
    reg.strings
        .get(key)
        .cloned()
        .unwrap_or_else(|| default.to_string())
}

/// Persist Notepad preferences to registry (`npinit.c:SaveGlobals`).
// PORT-REF: notepad.exe:npinit.c:SaveGlobals
pub fn save_globals(reg: &mut NotepadRegistry, state: &NotepadState, ps: &PageSetupState) {
    reg_write_int(reg, "fWrap", i32::from(state.word_wrap));
    reg_write_int(reg, "StatusBar", i32::from(state.status_bar));
    reg_write_int(reg, "iMarginLeft", ps.margins.left);
    reg_write_int(reg, "iMarginTop", ps.margins.top);
    reg_write_int(reg, "iMarginRight", ps.margins.right);
    reg_write_int(reg, "iMarginBottom", ps.margins.bottom);
    reg_write_string(reg, "szHeader", &ps.header);
    reg_write_string(reg, "szTrailer", &ps.footer);
}

/// Load Notepad preferences from registry (`npinit.c:GetGlobals`).
// PORT-REF: notepad.exe:npinit.c:GetGlobals
pub fn get_globals(reg: &NotepadRegistry, state: &mut NotepadState, ps: &mut PageSetupState) {
    state.word_wrap = reg_get_int(reg, "fWrap", 0) != 0;
    state.status_bar = !state.word_wrap && reg_get_int(reg, "StatusBar", 0) != 0;
    ps.margins.left = reg_get_int(reg, "iMarginLeft", ps.margins.left);
    ps.margins.top = reg_get_int(reg, "iMarginTop", ps.margins.top);
    ps.margins.right = reg_get_int(reg, "iMarginRight", ps.margins.right);
    ps.margins.bottom = reg_get_int(reg, "iMarginBottom", ps.margins.bottom);
    ps.header = reg_get_string(reg, "szHeader", &ps.header);
    ps.footer = reg_get_string(reg, "szTrailer", &ps.footer);
}

/// Case-insensitive bounded ASCII prefix comparison (`npinit.c:lstrncmpi`).
// PORT-REF: notepad.exe:npinit.c:lstrncmpi
pub fn lstrncmpi(a: &str, b: &str, count: usize) -> i32 {
    let mut ai = a.chars().take(count);
    let mut bi = b.chars().take(count);
    loop {
        match (ai.next(), bi.next()) {
            (Some(ca), Some(cb)) => {
                let la = ca.to_ascii_lowercase() as i32;
                let lb = cb.to_ascii_lowercase() as i32;
                if la != lb {
                    return la - lb;
                }
            }
            (Some(ca), None) => return ca.to_ascii_lowercase() as i32,
            (None, Some(cb)) => return -(cb.to_ascii_lowercase() as i32),
            (None, None) => return 0,
        }
    }
}

/// Skip leading ASCII spaces and tabs (`npinit.c:SkipBlanks`).
// PORT-REF: notepad.exe:npinit.c:SkipBlanks
pub fn skip_blanks(s: &str) -> &str {
    s.trim_start_matches(|c: char| c == ' ' || c == '\t')
}

/// Extract the next filename token (quoted or unquoted) from a command line (`npinit.c:GetFileName`).
// PORT-REF: notepad.exe:npinit.c:GetFileName
pub fn get_file_name(cmd: &str) -> (String, &str) {
    let s = skip_blanks(cmd);
    if let Some(after_quote) = s.strip_prefix('"') {
        if let Some(end) = after_quote.find('"') {
            return (after_quote[..end].to_string(), &after_quote[end + 1..]);
        }
        return (after_quote.to_string(), "");
    }
    match s.find(|c: char| c == ' ' || c == '\t') {
        Some(idx) => (s[..idx].to_string(), &s[idx..]),
        None => (s.to_string(), ""),
    }
}

/// Measure total string table buffer size (`npinit.c:SizeStrings`).
// PORT-REF: notepad.exe:npinit.c:SizeStrings
pub fn size_strings(strings: &[&str]) -> usize {
    strings.iter().map(|s| s.len() + 1).sum()
}

/// Load core string table entries (`npinit.c:InitStrings`).
// PORT-REF: notepad.exe:npinit.c:InitStrings
pub fn init_strings() -> (String, String, String) {
    (
        load_string(IDS_UNTITLED).to_string(),
        load_string(IDS_HEADER).to_string(),
        load_string(IDS_FOOTER).to_string(),
    )
}

/// Parsed command-line shell options (`ProcessSetupOption`, `ProcessShellOptions`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellOptions {
    pub setup_mode: bool,
    pub print_default: bool,
    pub print_to_printer: Option<String>,
    pub force_encoding: NpFileType,
    pub filename: Option<String>,
}

impl Default for ShellOptions {
    fn default() -> Self {
        Self {
            setup_mode: false,
            print_default: false,
            print_to_printer: None,
            force_encoding: NpFileType::FtUnknown,
            filename: None,
        }
    }
}

/// Check for `/.SETUP` option (`npinit.c:ProcessSetupOption`).
// PORT-REF: notepad.exe:npinit.c:ProcessSetupOption
pub fn process_setup_option(cmd: &str) -> (bool, &str) {
    let s = skip_blanks(cmd);
    if lstrncmpi(s, "/.SETUP", 7) == 0 {
        (true, skip_blanks(&s[7..]))
    } else {
        (false, s)
    }
}

/// Parse `/A`, `/W`, `/P`, `/PT` command-line switches (`npinit.c:ProcessShellOptions`).
// PORT-REF: notepad.exe:npinit.c:ProcessShellOptions
pub fn process_shell_options(cmd: &str) -> ShellOptions {
    let (setup_mode, mut rest) = process_setup_option(cmd);
    let mut opts = ShellOptions {
        setup_mode,
        force_encoding: NpFileType::FtUnknown,
        ..Default::default()
    };

    loop {
        rest = skip_blanks(rest);
        if lstrncmpi(rest, "/A", 2) == 0 {
            opts.force_encoding = NpFileType::FtAnsi;
            rest = &rest[2..];
        } else if lstrncmpi(rest, "/W", 2) == 0 {
            opts.force_encoding = NpFileType::FtUnicode;
            rest = &rest[2..];
        } else if lstrncmpi(rest, "/PT", 3) == 0 {
            rest = &rest[3..];
            let (fname, after_file) = get_file_name(rest);
            if !fname.is_empty() {
                opts.filename = Some(fname);
            }
            let (printer, after_printer) = get_file_name(after_file);
            if !printer.is_empty() {
                opts.print_to_printer = Some(printer);
            }
            rest = after_printer;
            break;
        } else if lstrncmpi(rest, "/P", 2) == 0 {
            opts.print_default = true;
            rest = &rest[2..];
        } else {
            break;
        }
    }

    if opts.filename.is_none() {
        let (fname, _) = get_file_name(rest);
        if !fname.is_empty() {
            opts.filename = Some(fname);
        }
    }
    opts
}

/// Build Open/Save dialog filter string (`npinit.c:CreateFilter`).
// PORT-REF: notepad.exe:npinit.c:CreateFilter
pub fn create_filter() -> Vec<(&'static str, &'static str)> {
    vec![("Text Documents (*.txt)", "*.txt"), ("All Files", "*.*")]
}

/// Top-level window enumeration callback for `/.SETUP` mode (`npinit.c:EnumProc`).
// PORT-REF: notepad.exe:npinit.c:EnumProc
pub fn enum_proc(window_class: &str, target_class: &str) -> bool {
    window_class != target_class
}

/// Register the `"Notepad"` window class (`npinit.c:NPRegister`).
// PORT-REF: notepad.exe:npinit.c:NPRegister
pub fn np_register() -> &'static str {
    "Notepad"
}

/// Query locale measurement system (`npinit.c:InitLocale`).
// PORT-REF: notepad.exe:npinit.c:InitLocale
pub fn init_locale(english_measure: bool, ps: &mut PageSetupState) {
    set_page_setup_defaults(ps, english_measure);
}

/// Full Notepad startup initialization (`npinit.c:NPInit`).
// PORT-REF: notepad.exe:npinit.c:NPInit
pub fn np_init(
    cmd_line: &str,
    reg: &NotepadRegistry,
    english_measure: bool,
) -> (NotepadState, PageSetupState, ShellOptions) {
    let _class = np_register();
    let _strings = init_strings();
    let mut state = NotepadState::new();
    let mut ps = PageSetupState::default();
    init_locale(english_measure, &mut ps);
    get_globals(reg, &mut state, &mut ps);
    let args = skip_program_name(cmd_line);
    let opts = process_shell_options(args);
    if opts.force_encoding != NpFileType::FtUnknown {
        state.opened_as = opts.force_encoding;
        state.save_as = opts.force_encoding;
    }
    (state, ps, opts)
}

// ============================================================================
// Modern Windows 11 Notepad Extensions: Multi-Tab Session & Zoom
// ============================================================================

pub const ZOOM_MIN_PERCENT: u16 = 10;
pub const ZOOM_MAX_PERCENT: u16 = 500;
pub const ZOOM_DEFAULT_PERCENT: u16 = 100;
pub const ZOOM_STEP_PERCENT: u16 = 10;

/// Single tab in Windows 11 Notepad.
#[derive(Debug, Clone)]
pub struct NotepadTab {
    pub id: u64,
    pub state: NotepadState,
    pub zoom_percent: u16,
}

impl NotepadTab {
    pub fn title_with_dirty_dot(&self) -> String {
        let base = if self.state.untitled || self.state.file_name.is_empty() {
            load_string(IDS_UNTITLED)
        } else {
            p_file_in_path(&self.state.file_name)
        };
        if self.state.modified {
            format!("\u{25CF} {}", base)
        } else {
            base.to_string()
        }
    }

    pub fn char_count(&self) -> usize {
        self.state.char_len()
    }

    pub fn word_count(&self) -> usize {
        self.state.text.split_whitespace().count()
    }

    pub fn zoom_in(&mut self) -> u16 {
        self.zoom_percent = (self.zoom_percent.saturating_add(ZOOM_STEP_PERCENT))
            .min(ZOOM_MAX_PERCENT);
        self.zoom_percent
    }

    pub fn zoom_out(&mut self) -> u16 {
        self.zoom_percent = (self.zoom_percent.saturating_sub(ZOOM_STEP_PERCENT))
            .max(ZOOM_MIN_PERCENT);
        self.zoom_percent
    }

    pub fn zoom_reset(&mut self) -> u16 {
        self.zoom_percent = ZOOM_DEFAULT_PERCENT;
        self.zoom_percent
    }

    pub fn set_zoom(&mut self, percent: u16) -> u16 {
        self.zoom_percent = percent.clamp(ZOOM_MIN_PERCENT, ZOOM_MAX_PERCENT);
        self.zoom_percent
    }
}

/// Serializable snapshot of a tab for Windows 11 session restore.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabSnapshot {
    pub filename: String,
    pub untitled: bool,
    pub text: String,
    pub dirty: bool,
    pub file_type: NpFileType,
    pub sel_start: usize,
    pub sel_end: usize,
    pub zoom_percent: u16,
}

/// Serializable snapshot of the full multi-tab Notepad session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub active_index: usize,
    pub tabs: Vec<TabSnapshot>,
}

/// Windows 11 multi-tab Notepad session manager.
#[derive(Debug, Clone)]
pub struct NotepadTabSession {
    tabs: Vec<NotepadTab>,
    active_index: usize,
    next_id: u64,
}

impl Default for NotepadTabSession {
    fn default() -> Self {
        Self::new()
    }
}

impl NotepadTabSession {
    pub fn new() -> Self {
        let mut session = Self {
            tabs: Vec::new(),
            active_index: 0,
            next_id: 1,
        };
        session.open_new_tab();
        session
    }

    pub fn tab_count(&self) -> usize {
        self.tabs.len()
    }

    pub fn active_index(&self) -> usize {
        self.active_index
    }

    pub fn active_tab(&self) -> &NotepadTab {
        &self.tabs[self.active_index]
    }

    pub fn active_tab_mut(&mut self) -> &mut NotepadTab {
        &mut self.tabs[self.active_index]
    }

    pub fn tabs(&self) -> &[NotepadTab] {
        &self.tabs
    }

    pub fn open_new_tab(&mut self) -> usize {
        let id = self.next_id;
        self.next_id += 1;
        self.tabs.push(NotepadTab {
            id,
            state: NotepadState::new(),
            zoom_percent: ZOOM_DEFAULT_PERCENT,
        });
        self.active_index = self.tabs.len() - 1;
        self.active_index
    }

    pub fn open_file_in_tab(
        &mut self,
        filename: &str,
        bytes: &[u8],
        encoding: NpFileType,
        now_str: &str,
    ) -> usize {
        let idx = self.open_new_tab();
        load_file(&mut self.tabs[idx].state, filename, bytes, encoding, now_str);
        idx
    }

    pub fn switch_tab(&mut self, index: usize) -> bool {
        if index < self.tabs.len() {
            self.active_index = index;
            true
        } else {
            false
        }
    }

    pub fn next_tab(&mut self) -> usize {
        if !self.tabs.is_empty() {
            self.active_index = (self.active_index + 1) % self.tabs.len();
        }
        self.active_index
    }

    pub fn prev_tab(&mut self) -> usize {
        if !self.tabs.is_empty() {
            self.active_index = if self.active_index == 0 {
                self.tabs.len() - 1
            } else {
                self.active_index - 1
            };
        }
        self.active_index
    }

    /// Close tab at `index`. If `force` is false and the tab is dirty, returns `false`
    /// so the caller can prompt to save. Always keeps at least one tab open.
    pub fn close_tab(&mut self, index: usize, force: bool) -> bool {
        if index >= self.tabs.len() {
            return false;
        }
        if !force && self.tabs[index].state.modified {
            return false;
        }
        self.tabs.remove(index);
        if self.tabs.is_empty() {
            self.open_new_tab();
        } else if self.active_index >= self.tabs.len() {
            self.active_index = self.tabs.len() - 1;
        }
        true
    }

    /// Handle Ctrl+Plus / Ctrl+Minus / Ctrl+0 zoom shortcuts on the active tab.
    pub fn handle_zoom_shortcut(&mut self, vk: u16, ctrl: bool) -> Option<u16> {
        if !ctrl {
            return None;
        }
        const VK_OEM_PLUS: u16 = 0xBB;
        const VK_ADD: u16 = 0x6B;
        const VK_OEM_MINUS: u16 = 0xBD;
        const VK_SUBTRACT: u16 = 0x6D;
        const VK_0: u16 = b'0' as u16;
        const VK_NUMPAD0: u16 = 0x60;

        match vk {
            VK_OEM_PLUS | VK_ADD => Some(self.active_tab_mut().zoom_in()),
            VK_OEM_MINUS | VK_SUBTRACT => Some(self.active_tab_mut().zoom_out()),
            VK_0 | VK_NUMPAD0 => Some(self.active_tab_mut().zoom_reset()),
            _ => None,
        }
    }

    /// Capture all open tabs and unsaved buffers for session restore.
    pub fn snapshot(&self) -> SessionSnapshot {
        SessionSnapshot {
            active_index: self.active_index,
            tabs: self
                .tabs
                .iter()
                .map(|t| TabSnapshot {
                    filename: t.state.file_name.clone(),
                    untitled: t.state.untitled,
                    text: t.state.text.clone(),
                    dirty: t.state.modified,
                    file_type: t.state.opened_as,
                    sel_start: t.state.sel_start,
                    sel_end: t.state.sel_end,
                    zoom_percent: t.zoom_percent,
                })
                .collect(),
        }
    }

    /// Restore a previously captured session snapshot.
    pub fn restore(snapshot: SessionSnapshot) -> Self {
        if snapshot.tabs.is_empty() {
            return Self::new();
        }
        let mut next_id = 1u64;
        let tabs: Vec<NotepadTab> = snapshot
            .tabs
            .into_iter()
            .map(|snap| {
                let id = next_id;
                next_id += 1;
                let mut state = NotepadState::new();
                state.file_name = snap.filename;
                state.untitled = snap.untitled;
                state.text = snap.text;
                state.modified = snap.dirty;
                state.opened_as = snap.file_type;
                state.save_as = snap.file_type;
                state.set_selection(snap.sel_start, snap.sel_end);
                if !state.untitled {
                    let fname = state.file_name.clone();
                    state.set_title(&fname);
                }
                state.update_status_bar(true);
                NotepadTab {
                    id,
                    state,
                    zoom_percent: snap.zoom_percent.clamp(ZOOM_MIN_PERCENT, ZOOM_MAX_PERCENT),
                }
            })
            .collect();
        let active_index = snapshot.active_index.min(tabs.len() - 1);
        Self {
            tabs,
            active_index,
            next_id,
        }
    }
}
