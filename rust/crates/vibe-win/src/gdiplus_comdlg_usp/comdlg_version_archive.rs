//! Windows `comdlg32.dll`, `version.dll`, `lz32.dll`, and `cabinet.dll`
//! zero-dependency safe Rust runtime implementations.

#![allow(non_snake_case)]

use std::collections::{HashMap, VecDeque};

// ============================================================================
// comdlg32.dll (Common Dialog Boxes)
// ============================================================================

pub const OFN_ALLOWMULTISELECT: u32 = 0x0000_0200;
pub const OFN_EXPLORER: u32 = 0x0008_0000;
pub const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
pub const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
pub const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
pub const OFN_HIDEREADONLY: u32 = 0x0000_0004;

pub const CDERR_OK: u32 = 0x0000;
pub const CDERR_STRUCTSIZE: u32 = 0x0001;
pub const CDERR_INITIALIZATION: u32 = 0x0002;
pub const CDERR_DIALOGFAILURE: u32 = 0xFFFF;
pub const PDERR_NODEFAULTPRN: u32 = 0x1008;
pub const CFERR_NOFONTS: u32 = 0x2005;
pub const FNERR_SUBCLASSFAILURE: u32 = 0x3001;
pub const FNERR_INVALIDFILENAME: u32 = 0x3002;
pub const FNERR_BUFFERTOOSMALL: u32 = 0x3003;
pub const FRERR_BUFFERLENGTHZERO: u32 = 0x4001;

pub const CC_RGBINIT: u32 = 0x0000_0001;
pub const CC_FULLOPEN: u32 = 0x0000_0002;

pub const CF_SCREENFONTS: u32 = 0x0000_0001;
pub const CF_INITTOLOGFONTSTRUCT: u32 = 0x0000_0040;
pub const CF_EFFECTS: u32 = 0x0000_0100;

pub const PD_RESULT_CANCEL: u32 = 0;
pub const PD_RESULT_PRINT: u32 = 1;
pub const PD_RESULT_APPLY: u32 = 2;

pub const FR_DOWN: u32 = 0x0000_0001;
pub const FR_WHOLEWORD: u32 = 0x0000_0002;
pub const FR_MATCHCASE: u32 = 0x0000_0004;
pub const FR_FINDNEXT: u32 = 0x0000_0008;
pub const FR_REPLACE: u32 = 0x0000_0010;
pub const FR_REPLACEALL: u32 = 0x0000_0020;

pub const COMDLG_S_OK: i32 = 0;
pub const COMDLG_E_INVALIDARG: i32 = -2147024809; // 0x80070057

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFilter {
    pub description: String,
    pub patterns: Vec<String>,
}

/// Parse a Windows double-NUL-terminated filter string such as:
/// `"Text Files\0*.txt\0All Files\0*.*\0\0"`.
pub fn parse_double_nul_filter(filter: &str) -> Vec<FileFilter> {
    let mut parts = filter.split('\0');
    let mut out = Vec::new();
    while let Some(desc) = parts.next() {
        if desc.is_empty() {
            break;
        }
        let Some(pat_str) = parts.next() else {
            break;
        };
        if pat_str.is_empty() {
            break;
        }
        let patterns = pat_str
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        out.push(FileFilter {
            description: desc.to_string(),
            patterns,
        });
    }
    out
}

/// Parse a UTF-16 double-NUL-terminated filter buffer into `FileFilter` entries.
pub fn parse_double_nul_filter_utf16(filter: &[u16]) -> Vec<FileFilter> {
    let mut out = Vec::new();
    let mut idx = 0usize;
    while idx < filter.len() {
        let start_desc = idx;
        while idx < filter.len() && filter[idx] != 0 {
            idx += 1;
        }
        if idx == start_desc {
            break;
        }
        let desc = String::from_utf16_lossy(&filter[start_desc..idx]);
        if idx >= filter.len() {
            break;
        }
        idx += 1; // skip NUL
        let start_pat = idx;
        while idx < filter.len() && filter[idx] != 0 {
            idx += 1;
        }
        if idx == start_pat {
            break;
        }
        let pat_str = String::from_utf16_lossy(&filter[start_pat..idx]);
        let patterns = pat_str
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        out.push(FileFilter {
            description: desc,
            patterns,
        });
        if idx < filter.len() {
            idx += 1; // skip NUL
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFileNameW {
    pub hwnd_owner: u32,
    pub filter: String,
    pub filter_index: u32,
    pub file: String,
    pub max_file: usize,
    pub initial_dir: String,
    pub title: String,
    pub flags: u32,
    pub file_offset: u16,
    pub file_extension: u16,
    pub def_ext: Option<String>,
    pub selected_files: Vec<String>,
}

impl Default for OpenFileNameW {
    fn default() -> Self {
        Self {
            hwnd_owner: 0,
            filter: String::new(),
            filter_index: 1,
            file: String::new(),
            max_file: 260,
            initial_dir: String::new(),
            title: String::new(),
            flags: 0,
            file_offset: 0,
            file_extension: 0,
            def_ext: None,
            selected_files: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ChooseColorW {
    pub hwnd_owner: u32,
    pub rgb_result: u32,
    pub cust_colors: [u32; 16],
    pub flags: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogFontW {
    pub lf_height: i32,
    pub lf_weight: i32,
    pub lf_italic: bool,
    pub lf_underline: bool,
    pub lf_strike_out: bool,
    pub lf_face_name: String,
}

impl Default for LogFontW {
    fn default() -> Self {
        Self {
            lf_height: -13,
            lf_weight: 400,
            lf_italic: false,
            lf_underline: false,
            lf_strike_out: false,
            lf_face_name: "Tahoma".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ChooseFontW {
    pub hwnd_owner: u32,
    pub log_font: LogFontW,
    pub i_point_size: i32,
    pub flags: u32,
    pub rgb_colors: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintDlgExW {
    pub hwnd_owner: u32,
    pub flags: u32,
    pub n_copies: u32,
    pub n_min_page: u32,
    pub n_max_page: u32,
    pub n_start_page: u32,
    pub dw_result_action: u32,
    pub printer_name: String,
}

impl Default for PrintDlgExW {
    fn default() -> Self {
        Self {
            hwnd_owner: 0,
            flags: 0,
            n_copies: 1,
            n_min_page: 1,
            n_max_page: 1,
            n_start_page: 1,
            dw_result_action: PD_RESULT_CANCEL,
            printer_name: "vibeOS Virtual Printer".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FindReplaceW {
    pub hwnd_owner: u32,
    pub flags: u32,
    pub find_what: String,
    pub replace_with: String,
    pub buffer_len: usize,
}

fn compute_path_offsets(path: &str) -> (u16, u16) {
    let last_sep = path.rfind(['\\', '/']);
    let file_offset = last_sep.map(|i| i + 1).unwrap_or(0);
    let file_part = &path[file_offset..];
    let ext_offset = file_part
        .rfind('.')
        .map(|dot| file_offset + dot + 1)
        .unwrap_or(0);
    (file_offset as u16, ext_offset as u16)
}

fn split_dir_and_name(path: &str) -> (&str, &str) {
    if let Some(pos) = path.rfind(['\\', '/']) {
        (&path[..pos], &path[pos + 1..])
    } else {
        ("", path)
    }
}

fn apply_default_extension(path: &str, def_ext: Option<&str>) -> String {
    let Some(ext) = def_ext else {
        return path.to_string();
    };
    let clean_ext = ext.trim_start_matches('.');
    if clean_ext.is_empty() {
        return path.to_string();
    }
    let (_, name) = split_dir_and_name(path);
    if name.contains('.') {
        path.to_string()
    } else {
        format!("{path}.{clean_ext}")
    }
}

#[derive(Debug, Default)]
pub struct ComDlg32Host {
    last_error: u32,
    queued_open: VecDeque<Option<Vec<String>>>,
    queued_save: VecDeque<Option<String>>,
    queued_color: VecDeque<Option<u32>>,
    queued_font: VecDeque<Option<(LogFontW, i32, u32)>>,
    queued_print: VecDeque<(u32, u32, String)>,
    active_find_dialogs: HashMap<u32, (bool, FindReplaceW)>,
    next_dialog_hwnd: u32,
}

impl ComDlg32Host {
    pub fn new() -> Self {
        Self {
            last_error: CDERR_OK,
            queued_open: VecDeque::new(),
            queued_save: VecDeque::new(),
            queued_color: VecDeque::new(),
            queued_font: VecDeque::new(),
            queued_print: VecDeque::new(),
            active_find_dialogs: HashMap::new(),
            next_dialog_hwnd: 0x0005_0000,
        }
    }

    pub fn queue_open_result(&mut self, files: Option<Vec<String>>) {
        self.queued_open.push_back(files);
    }

    pub fn queue_save_result(&mut self, file: Option<String>) {
        self.queued_save.push_back(file);
    }

    pub fn queue_color_result(&mut self, rgb: Option<u32>) {
        self.queued_color.push_back(rgb);
    }

    pub fn queue_font_result(&mut self, font: Option<(LogFontW, i32, u32)>) {
        self.queued_font.push_back(font);
    }

    pub fn queue_print_result(&mut self, result_action: u32, copies: u32, printer: String) {
        self.queued_print.push_back((result_action, copies, printer));
    }

    pub fn CommDlgExtendedError(&self) -> u32 {
        self.last_error
    }

    pub fn GetOpenFileNameW(&mut self, ofn: &mut OpenFileNameW) -> bool {
        self.last_error = CDERR_OK;
        if ofn.max_file == 0 {
            self.last_error = FNERR_BUFFERTOOSMALL;
            return false;
        }
        let _parsed_filters = parse_double_nul_filter(&ofn.filter);

        let chosen = match self.queued_open.pop_front() {
            Some(Some(files)) if !files.is_empty() => files,
            Some(None) | Some(Some(_)) => return false, // user cancelled
            None => {
                if !ofn.file.is_empty() {
                    vec![ofn.file.clone()]
                } else {
                    return false;
                }
            }
        };

        let multi = (ofn.flags & OFN_ALLOWMULTISELECT) != 0;
        let explorer = (ofn.flags & OFN_EXPLORER) != 0;

        if multi && chosen.len() > 1 {
            let (base_dir, _) = split_dir_and_name(&chosen[0]);
            let mut names = Vec::with_capacity(chosen.len());
            for p in &chosen {
                let (_, name) = split_dir_and_name(p);
                names.push(name.to_string());
            }
            let encoded = if explorer {
                let mut s = String::from(base_dir);
                for n in &names {
                    s.push('\0');
                    s.push_str(n);
                }
                s.push('\0');
                s
            } else {
                let mut s = String::from(base_dir);
                for n in &names {
                    s.push(' ');
                    s.push_str(n);
                }
                s
            };
            let utf16_len = encoded.encode_utf16().count() + 1;
            if utf16_len > ofn.max_file {
                self.last_error = FNERR_BUFFERTOOSMALL;
                return false;
            }
            ofn.file = encoded;
            ofn.file_offset = (base_dir.len() + 1) as u16;
            ofn.file_extension = 0;
            ofn.selected_files = chosen;
            return true;
        }

        let single = apply_default_extension(&chosen[0], ofn.def_ext.as_deref());
        let utf16_len = single.encode_utf16().count() + 1;
        if utf16_len > ofn.max_file {
            self.last_error = FNERR_BUFFERTOOSMALL;
            return false;
        }
        let (fo, fe) = compute_path_offsets(&single);
        ofn.file = single.clone();
        ofn.file_offset = fo;
        ofn.file_extension = fe;
        ofn.selected_files = vec![single];
        true
    }

    pub fn GetSaveFileNameW(&mut self, ofn: &mut OpenFileNameW) -> bool {
        self.last_error = CDERR_OK;
        if ofn.max_file == 0 {
            self.last_error = FNERR_BUFFERTOOSMALL;
            return false;
        }
        let _parsed_filters = parse_double_nul_filter(&ofn.filter);

        let raw = match self.queued_save.pop_front() {
            Some(Some(path)) if !path.is_empty() => path,
            Some(_) => return false,
            None => {
                if !ofn.file.is_empty() {
                    ofn.file.clone()
                } else {
                    return false;
                }
            }
        };

        let final_path = apply_default_extension(&raw, ofn.def_ext.as_deref());
        let utf16_len = final_path.encode_utf16().count() + 1;
        if utf16_len > ofn.max_file {
            self.last_error = FNERR_BUFFERTOOSMALL;
            return false;
        }
        let (fo, fe) = compute_path_offsets(&final_path);
        ofn.file = final_path.clone();
        ofn.file_offset = fo;
        ofn.file_extension = fe;
        ofn.selected_files = vec![final_path];
        true
    }

    pub fn ChooseColorW(&mut self, cc: &mut ChooseColorW) -> bool {
        self.last_error = CDERR_OK;
        match self.queued_color.pop_front() {
            Some(Some(rgb)) => {
                cc.rgb_result = rgb & 0x00FF_FFFF;
                true
            }
            Some(None) => false,
            None => {
                if (cc.flags & CC_RGBINIT) != 0 {
                    cc.rgb_result &= 0x00FF_FFFF;
                }
                true
            }
        }
    }

    pub fn ChooseFontW(&mut self, cf: &mut ChooseFontW) -> bool {
        self.last_error = CDERR_OK;
        match self.queued_font.pop_front() {
            Some(Some((lf, pt_tenths, color))) => {
                cf.log_font = lf;
                cf.i_point_size = pt_tenths;
                cf.rgb_colors = color & 0x00FF_FFFF;
                true
            }
            Some(None) => false,
            None => {
                if cf.i_point_size == 0 {
                    cf.i_point_size = 100; // 10pt in tenths of a point
                }
                true
            }
        }
    }

    pub fn PrintDlgExW(&mut self, pd: &mut PrintDlgExW) -> i32 {
        self.last_error = CDERR_OK;
        if pd.n_min_page > pd.n_max_page && pd.n_max_page != 0 {
            return COMDLG_E_INVALIDARG;
        }
        if let Some((action, copies, printer)) = self.queued_print.pop_front() {
            pd.dw_result_action = action;
            pd.n_copies = copies.max(1);
            pd.printer_name = printer;
        } else {
            pd.dw_result_action = PD_RESULT_PRINT;
        }
        COMDLG_S_OK
    }

    pub fn FindTextW(&mut self, fr: &FindReplaceW) -> u32 {
        self.last_error = CDERR_OK;
        if fr.buffer_len == 0 {
            self.last_error = FRERR_BUFFERLENGTHZERO;
            return 0;
        }
        let hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(1).max(1);
        self.active_find_dialogs.insert(hwnd, (false, fr.clone()));
        hwnd
    }

    pub fn ReplaceTextW(&mut self, fr: &FindReplaceW) -> u32 {
        self.last_error = CDERR_OK;
        if fr.buffer_len == 0 {
            self.last_error = FRERR_BUFFERLENGTHZERO;
            return 0;
        }
        let hwnd = self.next_dialog_hwnd;
        self.next_dialog_hwnd = self.next_dialog_hwnd.wrapping_add(1).max(1);
        self.active_find_dialogs.insert(hwnd, (true, fr.clone()));
        hwnd
    }

    pub fn active_find_dialog(&self, hwnd: u32) -> Option<(bool, &FindReplaceW)> {
        self.active_find_dialogs
            .get(&hwnd)
            .map(|(is_replace, fr)| (*is_replace, fr))
    }
}

// ============================================================================
// version.dll (VS_VERSIONINFO / VS_FIXEDFILEINFO / StringFileInfo)
// ============================================================================

pub const VS_FFI_SIGNATURE: u32 = 0xFEEF_04BD;
pub const VS_FFI_STRUCVERSION: u32 = 0x0001_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VsFixedFileInfo {
    pub dw_signature: u32,
    pub dw_struc_version: u32,
    pub dw_file_version_ms: u32,
    pub dw_file_version_ls: u32,
    pub dw_product_version_ms: u32,
    pub dw_product_version_ls: u32,
    pub dw_file_flags_mask: u32,
    pub dw_file_flags: u32,
    pub dw_file_os: u32,
    pub dw_file_type: u32,
    pub dw_file_subtype: u32,
    pub dw_file_date_ms: u32,
    pub dw_file_date_ls: u32,
}

impl Default for VsFixedFileInfo {
    fn default() -> Self {
        Self {
            dw_signature: VS_FFI_SIGNATURE,
            dw_struc_version: VS_FFI_STRUCVERSION,
            dw_file_version_ms: 0x0005_0001,
            dw_file_version_ls: 0x0A28_0000,
            dw_product_version_ms: 0x0005_0001,
            dw_product_version_ls: 0x0A28_0000,
            dw_file_flags_mask: 0x0000_003F,
            dw_file_flags: 0,
            dw_file_os: 0x0004_0004, // VOS_NT_WINDOWS32
            dw_file_type: 0x0000_0001, // VFT_APP
            dw_file_subtype: 0,
            dw_file_date_ms: 0,
            dw_file_date_ls: 0,
        }
    }
}

impl VsFixedFileInfo {
    pub fn to_bytes(&self) -> [u8; 52] {
        let fields = [
            self.dw_signature,
            self.dw_struc_version,
            self.dw_file_version_ms,
            self.dw_file_version_ls,
            self.dw_product_version_ms,
            self.dw_product_version_ls,
            self.dw_file_flags_mask,
            self.dw_file_flags,
            self.dw_file_os,
            self.dw_file_type,
            self.dw_file_subtype,
            self.dw_file_date_ms,
            self.dw_file_date_ls,
        ];
        let mut out = [0u8; 52];
        for (i, f) in fields.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&f.to_le_bytes());
        }
        out
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 52 {
            return None;
        }
        let r = |idx: usize| -> u32 {
            u32::from_le_bytes([
                bytes[idx],
                bytes[idx + 1],
                bytes[idx + 2],
                bytes[idx + 3],
            ])
        };
        let sig = r(0);
        if sig != VS_FFI_SIGNATURE {
            return None;
        }
        Some(Self {
            dw_signature: sig,
            dw_struc_version: r(4),
            dw_file_version_ms: r(8),
            dw_file_version_ls: r(12),
            dw_product_version_ms: r(16),
            dw_product_version_ls: r(20),
            dw_file_flags_mask: r(24),
            dw_file_flags: r(28),
            dw_file_os: r(32),
            dw_file_type: r(36),
            dw_file_subtype: r(40),
            dw_file_date_ms: r(44),
            dw_file_date_ls: r(48),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerQueryResult {
    FixedFileInfo(VsFixedFileInfo),
    Translations(Vec<(u16, u16)>),
    StringValue(String),
    RawBytes(Vec<u8>),
}

#[derive(Debug, Clone)]
struct VersionBlock<'a> {
    key: String,
    w_type: u16,
    value: &'a [u8],
    children: Vec<VersionBlock<'a>>,
}

fn align4(n: usize) -> usize {
    (n + 3) & !3
}

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let slice = buf.get(off..off + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let slice = buf.get(off..off + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn parse_version_block<'a>(buf: &'a [u8], start: usize, limit: usize) -> Option<(VersionBlock<'a>, usize)> {
    if start + 6 > limit || limit > buf.len() {
        return None;
    }
    let w_length = read_u16_le(buf, start)? as usize;
    let w_value_length = read_u16_le(buf, start + 2)? as usize;
    let w_type = read_u16_le(buf, start + 4)?;
    if w_length < 6 || start + w_length > limit {
        return None;
    }
    let block_end = start + w_length;

    // Read NUL-terminated UTF-16LE szKey starting at start + 6.
    let mut pos = start + 6;
    let mut key_u16 = Vec::new();
    let mut found_nul = false;
    while pos + 2 <= block_end {
        let u = read_u16_le(buf, pos)?;
        pos += 2;
        if u == 0 {
            found_nul = true;
            break;
        }
        key_u16.push(u);
    }
    if !found_nul {
        return None;
    }
    let key = String::from_utf16_lossy(&key_u16);

    // Align to 4-byte boundary relative to buffer start.
    pos = align4(pos);
    let value_byte_len = if w_type == 1 {
        w_value_length.saturating_mul(2)
    } else {
        w_value_length
    };
    let val_end = pos.saturating_add(value_byte_len).min(block_end);
    let value = if pos <= val_end {
        &buf[pos..val_end]
    } else {
        &[]
    };
    pos = align4(val_end);

    let mut children = Vec::new();
    while pos + 6 <= block_end {
        let Some((child, next_pos)) = parse_version_block(buf, pos, block_end) else {
            break;
        };
        if next_pos <= pos {
            break;
        }
        children.push(child);
        pos = align4(next_pos);
    }

    Some((
        VersionBlock {
            key,
            w_type,
            value,
            children,
        },
        block_end,
    ))
}

fn push_utf16_nul(out: &mut Vec<u8>, s: &str) {
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
}

fn pad4(out: &mut Vec<u8>) {
    while (out.len() & 3) != 0 {
        out.push(0);
    }
}

fn write_version_block(
    out: &mut Vec<u8>,
    key: &str,
    w_type: u16,
    value_bytes: &[u8],
    value_len_field: u16,
    write_children: impl FnOnce(&mut Vec<u8>),
) {
    pad4(out);
    let start = out.len();
    out.extend_from_slice(&0u16.to_le_bytes()); // wLength placeholder
    out.extend_from_slice(&value_len_field.to_le_bytes());
    out.extend_from_slice(&w_type.to_le_bytes());
    push_utf16_nul(out, key);
    pad4(out);
    out.extend_from_slice(value_bytes);
    write_children(out);
    let total_len = (out.len() - start) as u16;
    out[start..start + 2].copy_from_slice(&total_len.to_le_bytes());
}

/// Build an authentic Win32 binary `VS_VERSIONINFO` resource blob.
pub fn build_vs_version_info(
    fixed: &VsFixedFileInfo,
    translations: &[(u16, u16)],
    string_tables: &[(&str, &[(&str, &str)])],
) -> Vec<u8> {
    let mut out = Vec::new();
    let ffi_bytes = fixed.to_bytes();

    write_version_block(
        &mut out,
        "VS_VERSION_INFO",
        0,
        &ffi_bytes,
        ffi_bytes.len() as u16,
        |buf| {
            if !string_tables.is_empty() {
                write_version_block(buf, "StringFileInfo", 1, &[], 0, |sfi| {
                    for (table_key, entries) in string_tables {
                        write_version_block(sfi, table_key, 1, &[], 0, |tbl| {
                            for (k, v) in *entries {
                                let mut v_bytes = Vec::new();
                                push_utf16_nul(&mut v_bytes, v);
                                let wchar_len = (v_bytes.len() / 2) as u16;
                                write_version_block(tbl, k, 1, &v_bytes, wchar_len, |_| {});
                            }
                        });
                    }
                });
            }
            if !translations.is_empty() {
                write_version_block(buf, "VarFileInfo", 1, &[], 0, |vfi| {
                    let mut t_bytes = Vec::with_capacity(translations.len() * 4);
                    for &(lang, cp) in translations {
                        t_bytes.extend_from_slice(&lang.to_le_bytes());
                        t_bytes.extend_from_slice(&cp.to_le_bytes());
                    }
                    write_version_block(
                        vfi,
                        "Translation",
                        0,
                        &t_bytes,
                        t_bytes.len() as u16,
                        |_| {},
                    );
                });
            }
        },
    );
    out
}

fn decode_utf16le_trimmed(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        let u = u16::from_le_bytes([bytes[i], bytes[i + 1]]);
        if u == 0 {
            break;
        }
        units.push(u);
        i += 2;
    }
    String::from_utf16_lossy(&units)
}

#[derive(Debug, Default)]
pub struct VersionHost {
    /// Map of lowercased file paths to raw binary `VS_VERSIONINFO` resource blobs.
    blobs: HashMap<String, Vec<u8>>,
}

impl VersionHost {
    pub fn new() -> Self {
        Self {
            blobs: HashMap::new(),
        }
    }

    pub fn register_file_version_blob(&mut self, path: &str, blob: Vec<u8>) {
        self.blobs.insert(path.to_ascii_lowercase(), blob);
    }

    pub fn GetFileVersionInfoSizeW(&self, filename: &str) -> u32 {
        self.blobs
            .get(&filename.to_ascii_lowercase())
            .map(|b| b.len() as u32)
            .unwrap_or(0)
    }

    pub fn GetFileVersionInfoW(&self, filename: &str, len: usize) -> Option<Vec<u8>> {
        let blob = self.blobs.get(&filename.to_ascii_lowercase())?;
        if len < blob.len() {
            return None;
        }
        Some(blob.clone())
    }

    pub fn VerQueryValueW(&self, block: &[u8], sub_block: &str) -> Option<VerQueryResult> {
        let (root, _) = parse_version_block(block, 0, block.len())?;
        if !root.key.eq_ignore_ascii_case("VS_VERSION_INFO") {
            return None;
        }
        let trimmed = sub_block.trim();
        if trimmed == "\\" || trimmed.is_empty() {
            let ffi = VsFixedFileInfo::from_bytes(root.value)?;
            return Some(VerQueryResult::FixedFileInfo(ffi));
        }

        let segments: Vec<&str> = trimmed
            .trim_start_matches('\\')
            .split('\\')
            .filter(|s| !s.is_empty())
            .collect();
        if segments.is_empty() {
            let ffi = VsFixedFileInfo::from_bytes(root.value)?;
            return Some(VerQueryResult::FixedFileInfo(ffi));
        }

        let mut cur = &root;
        for seg in &segments {
            cur = cur
                .children
                .iter()
                .find(|c| c.key.eq_ignore_ascii_case(seg))?;
        }

        if segments.len() == 2
            && segments[0].eq_ignore_ascii_case("VarFileInfo")
            && segments[1].eq_ignore_ascii_case("Translation")
        {
            let mut pairs = Vec::with_capacity(cur.value.len() / 4);
            let mut i = 0;
            while i + 3 < cur.value.len() {
                let lang = u16::from_le_bytes([cur.value[i], cur.value[i + 1]]);
                let cp = u16::from_le_bytes([cur.value[i + 2], cur.value[i + 3]]);
                pairs.push((lang, cp));
                i += 4;
            }
            return Some(VerQueryResult::Translations(pairs));
        }

        if cur.w_type == 1 {
            Some(VerQueryResult::StringValue(decode_utf16le_trimmed(cur.value)))
        } else {
            Some(VerQueryResult::RawBytes(cur.value.to_vec()))
        }
    }
}

// ============================================================================
// lz32.dll (SZDD LZSS) + cabinet.dll (MSCF .CAB / FDI)
// ============================================================================

pub const SZDD_MAGIC: [u8; 8] = [0x53, 0x5A, 0x44, 0x44, 0x88, 0xF0, 0x27, 0x33];
pub const SZDD_HEADER_LEN: usize = 14;
pub const SZDD_RING_SIZE: usize = 4096;
pub const SZDD_RING_MASK: usize = 4095;
pub const SZDD_INIT_POS: usize = 4096 - 16; // 4080

pub const LZERROR_BADINHANDLE: i32 = -1;
pub const LZERROR_BADOUTHANDLE: i32 = -2;
pub const LZERROR_READ: i32 = -3;
pub const LZERROR_WRITE: i32 = -4;
pub const LZERROR_GLOBALLOC: i32 = -5;
pub const LZERROR_BADVALUE: i32 = -7;
pub const LZERROR_UNKNOWNALG: i32 = -8;

pub const SEEK_SET: i32 = 0;
pub const SEEK_CUR: i32 = 1;
pub const SEEK_END: i32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SzddHeader {
    pub compression_mode: u8,
    pub missing_char: u8,
    pub expanded_length: u32,
}

pub fn parse_szdd_header(data: &[u8]) -> Option<SzddHeader> {
    if data.len() < SZDD_HEADER_LEN || data[0..8] != SZDD_MAGIC {
        return None;
    }
    let expanded_length = u32::from_le_bytes([data[10], data[11], data[12], data[13]]);
    Some(SzddHeader {
        compression_mode: data[8],
        missing_char: data[9],
        expanded_length,
    })
}

/// Exact Windows `SZDD` (`0x53 0x5A 0x44 0x44 0x88 0xF0 0x27 0x33`) LZSS decompressor.
pub fn szdd_decompress(data: &[u8]) -> Result<Vec<u8>, i32> {
    let hdr = parse_szdd_header(data).ok_or(LZERROR_UNKNOWNALG)?;
    if hdr.compression_mode != b'A' {
        return Err(LZERROR_UNKNOWNALG);
    }

    let expected = hdr.expanded_length as usize;
    let mut out = Vec::with_capacity(expected.min(16 * 1024 * 1024));
    let mut ring = [0x20u8; SZDD_RING_SIZE];
    let mut pos = SZDD_INIT_POS;
    let mut idx = SZDD_HEADER_LEN;

    while idx < data.len() && out.len() < expected {
        let control = data[idx];
        idx += 1;
        for bit in 0..8 {
            if idx >= data.len() || out.len() >= expected {
                break;
            }
            if ((control >> bit) & 1) != 0 {
                let literal = data[idx];
                idx += 1;
                out.push(literal);
                ring[pos] = literal;
                pos = (pos + 1) & SZDD_RING_MASK;
            } else {
                if idx + 1 >= data.len() {
                    return Err(LZERROR_READ);
                }
                let b0 = data[idx] as usize;
                let b1 = data[idx + 1] as usize;
                idx += 2;
                let offset = b0 | ((b1 & 0xF0) << 4);
                let length = (b1 & 0x0F) + 3;
                for k in 0..length {
                    if out.len() >= expected {
                        break;
                    }
                    let c = ring[(offset + k) & SZDD_RING_MASK];
                    out.push(c);
                    ring[pos] = c;
                    pos = (pos + 1) & SZDD_RING_MASK;
                }
            }
        }
    }

    if out.len() != expected {
        return Err(LZERROR_READ);
    }
    Ok(out)
}

/// Compress `input` into the Windows `SZDD` LZSS format.
pub fn szdd_compress(input: &[u8], missing_char: u8) -> Vec<u8> {
    let mut out = Vec::with_capacity(SZDD_HEADER_LEN + input.len());
    out.extend_from_slice(&SZDD_MAGIC);
    out.push(b'A');
    out.push(missing_char);
    out.extend_from_slice(&(input.len() as u32).to_le_bytes());

    let mut ring = [0x20u8; SZDD_RING_SIZE];
    let mut pos = SZDD_INIT_POS;
    let mut in_idx = 0usize;

    while in_idx < input.len() {
        let flag_pos = out.len();
        out.push(0u8);
        let mut flags = 0u8;

        for bit in 0..8 {
            if in_idx >= input.len() {
                break;
            }
            let max_len = (input.len() - in_idx).min(18);
            let mut best_len = 0usize;
            let mut best_off = 0usize;

            if max_len >= 3 {
                // Search recent ring buffer entries for the longest match (3..=18 bytes).
                for cand in 0..SZDD_RING_SIZE {
                    if ring[cand] != input[in_idx] {
                        continue;
                    }
                    let mut mlen = 1usize;
                    while mlen < max_len && ring[(cand + mlen) & SZDD_RING_MASK] == input[in_idx + mlen]
                    {
                        // Avoid matching bytes we would overwrite during the same copy unless overlapping cleanly.
                        if ((cand + mlen) & SZDD_RING_MASK) == ((pos + mlen) & SZDD_RING_MASK) {
                            break;
                        }
                        mlen += 1;
                    }
                    if mlen >= 3 && mlen > best_len {
                        best_len = mlen;
                        best_off = cand;
                        if best_len == max_len {
                            break;
                        }
                    }
                }
            }

            if best_len >= 3 {
                // Control bit 0 = match pair.
                let b0 = (best_off & 0xFF) as u8;
                let b1 = (((best_off >> 4) & 0xF0) | ((best_len - 3) & 0x0F)) as u8;
                out.push(b0);
                out.push(b1);
                for k in 0..best_len {
                    let b = input[in_idx + k];
                    ring[pos] = b;
                    pos = (pos + 1) & SZDD_RING_MASK;
                }
                in_idx += best_len;
            } else {
                // Control bit 1 = literal byte.
                flags |= 1 << bit;
                let b = input[in_idx];
                out.push(b);
                ring[pos] = b;
                pos = (pos + 1) & SZDD_RING_MASK;
                in_idx += 1;
            }
        }
        out[flag_pos] = flags;
    }

    out
}

// ---- cabinet.dll (MSCF .CAB) ----

pub const MSCF_SIGNATURE: u32 = 0x4643_534D; // "MSCF" little-endian
pub const CAB_FLAG_PREV_CABINET: u16 = 0x0001;
pub const CAB_FLAG_NEXT_CABINET: u16 = 0x0002;
pub const CAB_FLAG_RESERVE_PRESENT: u16 = 0x0004;

pub const CAB_COMPRESS_NONE: u16 = 0x0000;
pub const CAB_COMPRESS_MSZIP: u16 = 0x0001;
pub const CAB_COMPRESS_QUANTUM: u16 = 0x0002;
pub const CAB_COMPRESS_LZX: u16 = 0x0003;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FdiError {
    InvalidHandle,
    NotACabinet,
    CorruptCabinet,
    UnsupportedCompression(u16),
    ChecksumMismatch,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FdiCabinetInfo {
    pub cb_cabinet: u32,
    pub c_folders: u16,
    pub c_files: u16,
    pub set_id: u16,
    pub i_cabinet: u16,
    pub version_major: u8,
    pub version_minor: u8,
    pub has_prev: bool,
    pub has_next: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CabFolderHeader {
    pub coff_cab_start: u32,
    pub c_cfdata: u16,
    pub type_compress: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CabFileEntry {
    pub cb_file: u32,
    pub uoff_folder_start: u32,
    pub i_folder: u16,
    pub date: u16,
    pub time: u16,
    pub attribs: u16,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CabExtractedFile {
    pub name: String,
    pub data: Vec<u8>,
    pub date: u16,
    pub time: u16,
    pub attribs: u16,
}

/// Microsoft Cabinet `CFDATA` checksum algorithm (`CSUMCompute`).
pub fn cab_checksum(data: &[u8], seed: u32) -> u32 {
    let mut csum = seed;
    let mut i = 0usize;
    while i + 4 <= data.len() {
        let word = u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
        csum ^= word;
        i += 4;
    }
    let rem = data.len() - i;
    let mut tail = 0u32;
    if rem == 3 {
        tail = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
    } else if rem == 2 {
        tail = ((data[i] as u32) << 8) | (data[i + 1] as u32);
    } else if rem == 1 {
        tail = data[i] as u32;
    }
    csum ^ tail
}

fn read_cstr(buf: &[u8], pos: &mut usize) -> Option<String> {
    let start = *pos;
    while *pos < buf.len() && buf[*pos] != 0 {
        *pos += 1;
    }
    if *pos >= buf.len() {
        return None;
    }
    let s = String::from_utf8_lossy(&buf[start..*pos]).into_owned();
    *pos += 1;
    Some(s)
}

#[derive(Debug, Clone)]
struct ParsedCab {
    info: FdiCabinetInfo,
    cb_cfdata_reserve: usize,
    folders: Vec<CabFolderHeader>,
    files: Vec<CabFileEntry>,
}

fn parse_mscf_cabinet(data: &[u8]) -> Result<ParsedCab, FdiError> {
    if data.len() < 36 {
        return Err(FdiError::NotACabinet);
    }
    let sig = read_u32_le(data, 0).ok_or(FdiError::NotACabinet)?;
    if sig != MSCF_SIGNATURE {
        return Err(FdiError::NotACabinet);
    }
    let cb_cabinet = read_u32_le(data, 8).ok_or(FdiError::CorruptCabinet)?;
    let coff_files = read_u32_le(data, 16).ok_or(FdiError::CorruptCabinet)? as usize;
    let version_minor = data[24];
    let version_major = data[25];
    let c_folders = read_u16_le(data, 26).ok_or(FdiError::CorruptCabinet)?;
    let c_files = read_u16_le(data, 28).ok_or(FdiError::CorruptCabinet)?;
    let flags = read_u16_le(data, 30).ok_or(FdiError::CorruptCabinet)?;
    let set_id = read_u16_le(data, 32).ok_or(FdiError::CorruptCabinet)?;
    let i_cabinet = read_u16_le(data, 34).ok_or(FdiError::CorruptCabinet)?;

    let mut pos = 36usize;
    let mut cb_cffolder_reserve = 0usize;
    let mut cb_cfdata_reserve = 0usize;

    if (flags & CAB_FLAG_RESERVE_PRESENT) != 0 {
        if pos + 4 > data.len() {
            return Err(FdiError::CorruptCabinet);
        }
        let cb_cfheader = read_u16_le(data, pos).ok_or(FdiError::CorruptCabinet)? as usize;
        cb_cffolder_reserve = data[pos + 2] as usize;
        cb_cfdata_reserve = data[pos + 3] as usize;
        pos += 4 + cb_cfheader;
        if pos > data.len() {
            return Err(FdiError::CorruptCabinet);
        }
    }

    if (flags & CAB_FLAG_PREV_CABINET) != 0 {
        let _prev_cab = read_cstr(data, &mut pos).ok_or(FdiError::CorruptCabinet)?;
        let _prev_disk = read_cstr(data, &mut pos).ok_or(FdiError::CorruptCabinet)?;
    }
    if (flags & CAB_FLAG_NEXT_CABINET) != 0 {
        let _next_cab = read_cstr(data, &mut pos).ok_or(FdiError::CorruptCabinet)?;
        let _next_disk = read_cstr(data, &mut pos).ok_or(FdiError::CorruptCabinet)?;
    }

    let mut folders = Vec::with_capacity(c_folders as usize);
    for _ in 0..c_folders {
        if pos + 8 + cb_cffolder_reserve > data.len() {
            return Err(FdiError::CorruptCabinet);
        }
        let coff_cab_start = read_u32_le(data, pos).ok_or(FdiError::CorruptCabinet)?;
        let c_cfdata = read_u16_le(data, pos + 4).ok_or(FdiError::CorruptCabinet)?;
        let type_compress = read_u16_le(data, pos + 6).ok_or(FdiError::CorruptCabinet)?;
        pos += 8 + cb_cffolder_reserve;
        folders.push(CabFolderHeader {
            coff_cab_start,
            c_cfdata,
            type_compress,
        });
    }

    if coff_files > data.len() {
        return Err(FdiError::CorruptCabinet);
    }
    let mut fpos = coff_files;
    let mut files = Vec::with_capacity(c_files as usize);
    for _ in 0..c_files {
        if fpos + 16 > data.len() {
            return Err(FdiError::CorruptCabinet);
        }
        let cb_file = read_u32_le(data, fpos).ok_or(FdiError::CorruptCabinet)?;
        let uoff_folder_start = read_u32_le(data, fpos + 4).ok_or(FdiError::CorruptCabinet)?;
        let i_folder = read_u16_le(data, fpos + 8).ok_or(FdiError::CorruptCabinet)?;
        let date = read_u16_le(data, fpos + 10).ok_or(FdiError::CorruptCabinet)?;
        let time = read_u16_le(data, fpos + 12).ok_or(FdiError::CorruptCabinet)?;
        let attribs = read_u16_le(data, fpos + 14).ok_or(FdiError::CorruptCabinet)?;
        fpos += 16;
        let name = read_cstr(data, &mut fpos).ok_or(FdiError::CorruptCabinet)?;
        files.push(CabFileEntry {
            cb_file,
            uoff_folder_start,
            i_folder,
            date,
            time,
            attribs,
            name,
        });
    }

    Ok(ParsedCab {
        info: FdiCabinetInfo {
            cb_cabinet,
            c_folders,
            c_files,
            set_id,
            i_cabinet,
            version_major,
            version_minor,
            has_prev: (flags & CAB_FLAG_PREV_CABINET) != 0,
            has_next: (flags & CAB_FLAG_NEXT_CABINET) != 0,
        },
        cb_cfdata_reserve,
        folders,
        files,
    })
}

/// Build a valid uncompressed `MSCF` `.CAB` archive containing `files`, split into
/// `CFDATA` blocks of up to `block_size` bytes (defaulting to 32768 if 0).
pub fn build_uncompressed_cab(files: &[(&str, &[u8])], set_id: u16, block_size: usize) -> Vec<u8> {
    let max_blk = if block_size == 0 {
        32768
    } else {
        block_size.min(32768)
    };
    let mut folder_stream = Vec::new();
    let mut file_meta = Vec::with_capacity(files.len());
    for &(name, bytes) in files {
        let uoff = folder_stream.len() as u32;
        folder_stream.extend_from_slice(bytes);
        file_meta.push((name, bytes.len() as u32, uoff));
    }

    let mut cfdata_blocks = Vec::new();
    let mut c_cfdata: u16 = 0;
    let mut offset = 0usize;
    while offset < folder_stream.len() || (folder_stream.is_empty() && c_cfdata == 0) {
        let end = (offset + max_blk).min(folder_stream.len());
        let chunk = &folder_stream[offset..end];
        let cb = chunk.len() as u16;
        let mut hdr_tail = [0u8; 4];
        hdr_tail[0..2].copy_from_slice(&cb.to_le_bytes());
        hdr_tail[2..4].copy_from_slice(&cb.to_le_bytes());
        let csum = cab_checksum(&hdr_tail, cab_checksum(chunk, 0));
        cfdata_blocks.extend_from_slice(&csum.to_le_bytes());
        cfdata_blocks.extend_from_slice(&cb.to_le_bytes());
        cfdata_blocks.extend_from_slice(&cb.to_le_bytes());
        cfdata_blocks.extend_from_slice(chunk);
        c_cfdata = c_cfdata.saturating_add(1);
        offset = end;
        if folder_stream.is_empty() {
            break;
        }
    }

    let coff_files: u32 = 36 + 8; // CFHEADER (36) + 1 CFFOLDER (8)
    let mut cffiles_buf = Vec::new();
    for (name, cb_file, uoff) in &file_meta {
        cffiles_buf.extend_from_slice(&cb_file.to_le_bytes());
        cffiles_buf.extend_from_slice(&uoff.to_le_bytes());
        cffiles_buf.extend_from_slice(&0u16.to_le_bytes()); // iFolder = 0
        cffiles_buf.extend_from_slice(&0x3261u16.to_le_bytes()); // date
        cffiles_buf.extend_from_slice(&0x6000u16.to_le_bytes()); // time
        cffiles_buf.extend_from_slice(&0x0020u16.to_le_bytes()); // ARCHIVE attrib
        cffiles_buf.extend_from_slice(name.as_bytes());
        cffiles_buf.push(0);
    }

    let coff_cab_start: u32 = coff_files + (cffiles_buf.len() as u32);
    let cb_cabinet: u32 = coff_cab_start + (cfdata_blocks.len() as u32);

    let mut cab = Vec::with_capacity(cb_cabinet as usize);
    // CFHEADER (36 bytes)
    cab.extend_from_slice(&MSCF_SIGNATURE.to_le_bytes());
    cab.extend_from_slice(&0u32.to_le_bytes()); // reserved1
    cab.extend_from_slice(&cb_cabinet.to_le_bytes());
    cab.extend_from_slice(&0u32.to_le_bytes()); // reserved2
    cab.extend_from_slice(&coff_files.to_le_bytes());
    cab.extend_from_slice(&0u32.to_le_bytes()); // reserved3
    cab.push(3); // versionMinor
    cab.push(1); // versionMajor
    cab.extend_from_slice(&1u16.to_le_bytes()); // cFolders
    cab.extend_from_slice(&(files.len() as u16).to_le_bytes()); // cFiles
    cab.extend_from_slice(&0u16.to_le_bytes()); // flags
    cab.extend_from_slice(&set_id.to_le_bytes());
    cab.extend_from_slice(&0u16.to_le_bytes()); // iCabinet

    // CFFOLDER (8 bytes)
    cab.extend_from_slice(&coff_cab_start.to_le_bytes());
    cab.extend_from_slice(&c_cfdata.to_le_bytes());
    cab.extend_from_slice(&CAB_COMPRESS_NONE.to_le_bytes());

    // CFFILE entries
    cab.extend_from_slice(&cffiles_buf);

    // CFDATA blocks
    cab.extend_from_slice(&cfdata_blocks);

    cab
}

#[derive(Debug, Clone)]
struct LzFileHandle {
    data: Vec<u8>,
    pos: usize,
    writable: bool,
}

#[derive(Debug, Default)]
pub struct Lz32CabinetHost {
    virtual_files: HashMap<String, Vec<u8>>,
    lz_handles: HashMap<i32, LzFileHandle>,
    next_lz_handle: i32,
    fdi_contexts: HashMap<u32, bool>,
    next_fdi_handle: u32,
}

impl Lz32CabinetHost {
    pub fn new() -> Self {
        Self {
            virtual_files: HashMap::new(),
            lz_handles: HashMap::new(),
            next_lz_handle: 1,
            fdi_contexts: HashMap::new(),
            next_fdi_handle: 1,
        }
    }

    pub fn register_file(&mut self, path: &str, bytes: Vec<u8>) {
        self.virtual_files
            .insert(path.to_ascii_lowercase(), bytes);
    }

    pub fn create_writable_handle(&mut self) -> i32 {
        let hf = self.next_lz_handle;
        self.next_lz_handle = self.next_lz_handle.wrapping_add(1).max(1);
        self.lz_handles.insert(
            hf,
            LzFileHandle {
                data: Vec::new(),
                pos: 0,
                writable: true,
            },
        );
        hf
    }

    pub fn handle_data(&self, hf: i32) -> Option<&[u8]> {
        self.lz_handles.get(&hf).map(|h| h.data.as_slice())
    }

    pub fn LZOpenFileW(&mut self, path: &str) -> Result<i32, i32> {
        let raw = self
            .virtual_files
            .get(&path.to_ascii_lowercase())
            .ok_or(LZERROR_BADINHANDLE)?;
        let data = if parse_szdd_header(raw).is_some() {
            szdd_decompress(raw)?
        } else {
            raw.clone()
        };
        let hf = self.next_lz_handle;
        self.next_lz_handle = self.next_lz_handle.wrapping_add(1).max(1);
        self.lz_handles.insert(
            hf,
            LzFileHandle {
                data,
                pos: 0,
                writable: false,
            },
        );
        Ok(hf)
    }

    pub fn LZRead(&mut self, hf: i32, buf: &mut [u8]) -> Result<usize, i32> {
        let handle = self.lz_handles.get_mut(&hf).ok_or(LZERROR_BADINHANDLE)?;
        if handle.pos >= handle.data.len() {
            return Ok(0);
        }
        let avail = handle.data.len() - handle.pos;
        let n = avail.min(buf.len());
        buf[..n].copy_from_slice(&handle.data[handle.pos..handle.pos + n]);
        handle.pos += n;
        Ok(n)
    }

    pub fn LZSeek(&mut self, hf: i32, offset: i64, origin: i32) -> Result<usize, i32> {
        let handle = self.lz_handles.get_mut(&hf).ok_or(LZERROR_BADINHANDLE)?;
        let base = match origin {
            SEEK_SET => 0i64,
            SEEK_CUR => handle.pos as i64,
            SEEK_END => handle.data.len() as i64,
            _ => return Err(LZERROR_BADVALUE),
        };
        let next = base + offset;
        if next < 0 {
            return Err(LZERROR_BADVALUE);
        }
        handle.pos = next as usize;
        Ok(handle.pos)
    }

    pub fn LZCopy(&mut self, hf_source: i32, hf_dest: i32) -> Result<usize, i32> {
        let src_bytes = {
            let src = self
                .lz_handles
                .get_mut(&hf_source)
                .ok_or(LZERROR_BADINHANDLE)?;
            let slice = src.data.get(src.pos..).unwrap_or(&[]).to_vec();
            src.pos = src.data.len();
            slice
        };
        let dst = self
            .lz_handles
            .get_mut(&hf_dest)
            .ok_or(LZERROR_BADOUTHANDLE)?;
        if !dst.writable {
            return Err(LZERROR_WRITE);
        }
        let written = src_bytes.len();
        dst.data.extend_from_slice(&src_bytes);
        dst.pos = dst.data.len();
        Ok(written)
    }

    pub fn LZClose(&mut self, hf: i32) {
        self.lz_handles.remove(&hf);
    }

    pub fn GetExpandedNameW(&self, source: &str) -> Result<String, i32> {
        let raw = self
            .virtual_files
            .get(&source.to_ascii_lowercase())
            .ok_or(LZERROR_BADINHANDLE)?;
        let mut expanded = source.to_string();
        if let Some(hdr) = parse_szdd_header(raw) {
            if hdr.missing_char != 0 && expanded.ends_with('_') {
                expanded.pop();
                let ch = hdr.missing_char as char;
                // Match case of the filename stem like Windows lz32!GetExpandedNameW.
                let is_upper = expanded
                    .chars()
                    .rev()
                    .find(|c| c.is_ascii_alphabetic())
                    .map(|c| c.is_ascii_uppercase())
                    .unwrap_or(false);
                if is_upper {
                    expanded.push(ch.to_ascii_uppercase());
                } else {
                    expanded.push(ch);
                }
            }
        }
        Ok(expanded)
    }

    // ---- cabinet.dll FDI API ----

    pub fn FDICreate(&mut self) -> Result<u32, FdiError> {
        let hfdi = self.next_fdi_handle;
        self.next_fdi_handle = self.next_fdi_handle.wrapping_add(1).max(1);
        self.fdi_contexts.insert(hfdi, true);
        Ok(hfdi)
    }

    pub fn FDIIsCabinet(&self, hfdi: u32, data: &[u8]) -> Result<FdiCabinetInfo, FdiError> {
        if !self.fdi_contexts.contains_key(&hfdi) {
            return Err(FdiError::InvalidHandle);
        }
        let parsed = parse_mscf_cabinet(data)?;
        Ok(parsed.info)
    }

    pub fn FDICopy(
        &mut self,
        hfdi: u32,
        cabinet_data: &[u8],
    ) -> Result<Vec<CabExtractedFile>, FdiError> {
        if !self.fdi_contexts.contains_key(&hfdi) {
            return Err(FdiError::InvalidHandle);
        }
        let parsed = parse_mscf_cabinet(cabinet_data)?;

        let mut folder_buffers: Vec<Vec<u8>> = Vec::with_capacity(parsed.folders.len());
        for folder in &parsed.folders {
            let comp_type = folder.type_compress & 0x000F;
            if comp_type != CAB_COMPRESS_NONE {
                return Err(FdiError::UnsupportedCompression(comp_type));
            }
            let mut pos = folder.coff_cab_start as usize;
            let mut folder_bytes = Vec::new();
            for _ in 0..folder.c_cfdata {
                if pos + 8 + parsed.cb_cfdata_reserve > cabinet_data.len() {
                    return Err(FdiError::CorruptCabinet);
                }
                let csum = read_u32_le(cabinet_data, pos).ok_or(FdiError::CorruptCabinet)?;
                let cb_data = read_u16_le(cabinet_data, pos + 4).ok_or(FdiError::CorruptCabinet)? as usize;
                let cb_uncomp = read_u16_le(cabinet_data, pos + 6).ok_or(FdiError::CorruptCabinet)? as usize;
                let hdr_tail = &cabinet_data[pos + 4..pos + 8];
                pos += 8 + parsed.cb_cfdata_reserve;
                if pos + cb_data > cabinet_data.len() {
                    return Err(FdiError::CorruptCabinet);
                }
                let payload = &cabinet_data[pos..pos + cb_data];
                pos += cb_data;

                if csum != 0 {
                    let computed = cab_checksum(hdr_tail, cab_checksum(payload, 0));
                    if computed != csum {
                        return Err(FdiError::ChecksumMismatch);
                    }
                }
                if cb_data != cb_uncomp {
                    return Err(FdiError::CorruptCabinet);
                }
                folder_bytes.extend_from_slice(payload);
            }
            folder_buffers.push(folder_bytes);
        }

        let mut extracted = Vec::with_capacity(parsed.files.len());
        for file in &parsed.files {
            let folder_idx = file.i_folder as usize;
            let Some(fbuf) = folder_buffers.get(folder_idx) else {
                return Err(FdiError::CorruptCabinet);
            };
            let start = file.uoff_folder_start as usize;
            let end = start.saturating_add(file.cb_file as usize);
            if end > fbuf.len() {
                return Err(FdiError::CorruptCabinet);
            }
            extracted.push(CabExtractedFile {
                name: file.name.clone(),
                data: fbuf[start..end].to_vec(),
                date: file.date,
                time: file.time,
                attribs: file.attribs,
            });
        }
        Ok(extracted)
    }

    pub fn FDIDestroy(&mut self, hfdi: u32) -> bool {
        self.fdi_contexts.remove(&hfdi).is_some()
    }
}
