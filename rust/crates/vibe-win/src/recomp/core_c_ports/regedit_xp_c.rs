//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/regedit_xp_c.c`.
//!
//! Faithful port of Windows XP (NT 5.1) Registry Editor (`REGEDIT.EXE`,
//! window class `"RegEdit_RegEdit"`), modeling:
//! - Authentic NT 5.1 Win32 messages, `regresid.h` menu/command IDs, dialog IDs,
//!   control IDs, `REG_*` value types, `HKEY_*` root hives, and Find flags
//! - Case-insensitive hierarchical in-memory registry store (5 standard hives)
//! - Exact `.reg` v4 (`REGEDIT4`) and v5 (`Windows Registry Editor Version 5.00`)
//!   import/export serializer with UTF-16LE BOM handling, string escaping,
//!   `hex(t):` line wrapping/continuations, `[-...]` key deletion, and `=-` value deletion
//! - `REG_DWORD` (Hex/Dec), `REG_SZ` / `REG_EXPAND_SZ` / `REG_MULTI_SZ` string
//!   editor, and `RegEdit_HexEdit` 8-byte-per-row binary hex/ASCII editor
//! - Depth-first pre-order Key/Value/Data Find engine with stateful Find Next cursor
//! - `regedit_wnd_proc` message dispatch, splitter/layout math, and menu flags

#![forbid(unsafe_code)]

/* ------------------------------------------------------------------------- */
/* PE metadata and window class constants                                    */
/* ------------------------------------------------------------------------- */

pub const REGEDIT_PE_FILE_NAME: &str = "REGEDIT.EXE";
pub const REGEDIT_CLASS_MAIN: &str = "RegEdit_RegEdit";
pub const REGEDIT_CLASS_HEXEDIT: &str = "RegEdit_HexEdit";
pub const REGEDIT_CLASS_KEYTREE: &str = "SysTreeView32";
pub const REGEDIT_CLASS_VALUELIST: &str = "SysListView32";
pub const REGEDIT_CLASS_STATUSBAR: &str = "msctls_statusbar32";
pub const REGEDIT_ROOT_COMPUTER_NAME: &str = "My Computer";
pub const REGEDIT_DEFAULT_VALUE_LABEL: &str = "(Default)";
pub const REGEDIT_VALUE_NOT_SET_LABEL: &str = "(value not set)";
pub const REGEDIT_ZERO_BINARY_LABEL: &str = "(zero-length binary value)";
pub const REGEDIT_V4_HEADER: &str = "REGEDIT4";
pub const REGEDIT_V5_HEADER: &str = "Windows Registry Editor Version 5.00";

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_CONTEXTMENU: u32 = 0x007B;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_CUT: u32 = 0x0300;
pub const WM_COPY: u32 = 0x0301;
pub const WM_PASTE: u32 = 0x0302;
pub const WM_CLEAR: u32 = 0x0303;
pub const WM_USER: u32 = 0x0400;

/* HexEdit custom control messages */
pub const HEM_SETBUFFER: u32 = WM_USER + 1;
pub const HEM_GETBUFFER: u32 = WM_USER + 2;
pub const HEM_SETREADONLY: u32 = WM_USER + 3;

/* ------------------------------------------------------------------------- */
/* Win32 virtual key constants                                               */
/* ------------------------------------------------------------------------- */

pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_PRIOR: u32 = 0x21;
pub const VK_NEXT: u32 = 0x22;
pub const VK_END: u32 = 0x23;
pub const VK_HOME: u32 = 0x24;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_INSERT: u32 = 0x2D;
pub const VK_DELETE: u32 = 0x2E;
pub const VK_F1: u32 = 0x70;
pub const VK_F2: u32 = 0x71;
pub const VK_F3: u32 = 0x72;
pub const VK_F5: u32 = 0x74;
pub const VK_F6: u32 = 0x75;
pub const VK_F10: u32 = 0x79;

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 REGEDIT.EXE resource and command IDs (regresid.h)        */
/* ------------------------------------------------------------------------- */

pub const IDM_REGEDIT: u32 = 103;
pub const IDM_KEY_CONTEXT: u32 = 104;
pub const IDM_VALUE_CONTEXT: u32 = 105;

pub const IDMP_REGISTRY: u32 = 0x0200;
pub const IDMP_EDIT: u32 = 0x0201;
pub const IDMP_VIEW: u32 = 0x0202;
pub const IDMP_HELP: u32 = 0x0203;
pub const IDMP_NEW: u32 = 0x0204;
pub const IDMP_FAVORITES: u32 = 0x0205;

pub const ID_CYCLEFOCUS: u32 = 0x0280;
pub const ID_REFRESH: u32 = 0x0288;
pub const ID_CONNECT: u32 = 0x0291;
pub const ID_IMPORTREGFILE: u32 = 0x0292;
pub const ID_EXPORTREGFILE: u32 = 0x0293;
pub const ID_PRINT: u32 = 0x0294;
pub const ID_EXIT: u32 = 0x0295;
pub const ID_FIND: u32 = 0x0296;
pub const ID_NEWKEY: u32 = 0x0297;
pub const ID_NEWSTRINGVALUE: u32 = 0x0298;
pub const ID_NEWBINARYVALUE: u32 = 0x0299;
pub const ID_ABOUT: u32 = 0x029B;
pub const ID_STATUSBAR: u32 = 0x029C;
pub const ID_SPLIT: u32 = 0x029E;
pub const ID_FINDNEXT: u32 = 0x029F;
pub const ID_HELPTOPICS: u32 = 0x02A0;
pub const ID_NETSEPARATOR: u32 = 0x02A1;
pub const ID_NEWDWORDVALUE: u32 = 0x02A2;
pub const ID_COPYKEYNAME: u32 = 0x02A3;
pub const ID_NEWMULTSZVALUE: u32 = 0x02A4;
pub const ID_NEWEXPSZVALUE: u32 = 0x02A5;
pub const ID_PERMISSIONS: u32 = 0x02A6;
pub const ID_DISPLAYBINARY: u32 = 0x02A7;
pub const ID_LOADHIVE: u32 = 0x02A8;
pub const ID_UNLOADHIVE: u32 = 0x02A9;

pub const ID_DISCONNECT: u32 = 0x0300;
pub const ID_CONTEXTMENU: u32 = 0x0380;
pub const ID_MODIFY: u32 = 0x0390;
pub const ID_DELETE: u32 = 0x0391;
pub const ID_RENAME: u32 = 0x0392;
pub const ID_TOGGLE: u32 = 0x0393;
pub const ID_MODIFYBINARY: u32 = 0x0395;
pub const ID_REMOVEFAVORITE: u32 = 0x0500;
pub const ID_ADDTOFAVORITES: u32 = 0x0501;

pub const IDC_KEYTREE: u32 = 1;
pub const IDC_VALUELIST: u32 = 2;
pub const IDC_STATUSBAR: u32 = 3;

pub const IDD_EDITSTRINGVALUE: u32 = 102;
pub const IDD_EDITBINARYVALUE: u32 = 103;
pub const IDD_EDITDWORDVALUE: u32 = 111;
pub const IDD_EDITMULTISTRINGVALUE: u32 = 112;
pub const IDD_REGFIND: u32 = 109;
pub const IDD_REGFINDABORT: u32 = 110;
pub const IDD_ADDFAVORITE: u32 = 121;
pub const IDD_REMFAVORITE: u32 = 122;

pub const IDC_VALUENAME: u32 = 1000;
pub const IDC_VALUEDATA: u32 = 1001;
pub const IDC_HEXADECIMAL: u32 = 1002;
pub const IDC_DECIMAL: u32 = 1003;
pub const IDC_FINDWHAT: u32 = 1004;
pub const IDC_FORKEYS: u32 = 1005;
pub const IDC_FORVALUES: u32 = 1006;
pub const IDC_FORDATA: u32 = 1007;
pub const IDC_EXACTMATCH: u32 = 1008;
pub const IDC_FAVORITENAME: u32 = 1009;

/* ------------------------------------------------------------------------- */
/* Win32 Registry constants (winnt.h / winreg.h)                             */
/* ------------------------------------------------------------------------- */

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_DWORD_BIG_ENDIAN: u32 = 5;
pub const REG_LINK: u32 = 6;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_RESOURCE_LIST: u32 = 8;
pub const REG_FULL_RESOURCE_DESCRIPTOR: u32 = 9;
pub const REG_RESOURCE_REQUIREMENTS_LIST: u32 = 10;
pub const REG_QWORD: u32 = 11;

pub const HKEY_CLASSES_ROOT_ID: u32 = 0x8000_0000;
pub const HKEY_CURRENT_USER_ID: u32 = 0x8000_0001;
pub const HKEY_LOCAL_MACHINE_ID: u32 = 0x8000_0002;
pub const HKEY_USERS_ID: u32 = 0x8000_0003;
pub const HKEY_PERFORMANCE_DATA_ID: u32 = 0x8000_0004;
pub const HKEY_CURRENT_CONFIG_ID: u32 = 0x8000_0005;
pub const HKEY_DYN_DATA_ID: u32 = 0x8000_0006;

pub const FIND_KEYS: u32 = 0x0001;
pub const FIND_VALUES: u32 = 0x0002;
pub const FIND_DATA: u32 = 0x0004;
pub const FIND_EXACT: u32 = 0x0008;

pub const REG_FORMAT_V4: u32 = 4;
pub const REG_FORMAT_V5: u32 = 5;

pub const DWORD_BASE_DEC: u32 = 10;
pub const DWORD_BASE_HEX: u32 = 16;

pub const REGEDIT_PANE_KEYTREE: u32 = 0;
pub const REGEDIT_PANE_VALUELIST: u32 = 1;

pub const REGEDIT_SPLITTER_WIDTH: i32 = 4;
pub const REGEDIT_STATUSBAR_HEIGHT: i32 = 20;
pub const REGEDIT_DEFAULT_SPLITTER_X: i32 = 220;
pub const REGEDIT_MIN_PANE_WIDTH: i32 = 40;

pub const HEXEDIT_BYTES_PER_ROW: usize = 8;

pub const MF_FLAG_MODIFY: u32 = 0x0001;
pub const MF_FLAG_MODIFY_BINARY: u32 = 0x0002;
pub const MF_FLAG_DELETE: u32 = 0x0004;
pub const MF_FLAG_RENAME: u32 = 0x0008;
pub const MF_FLAG_COPYKEYNAME: u32 = 0x0010;
pub const MF_FLAG_NEW_KEY: u32 = 0x0020;
pub const MF_FLAG_NEW_VALUE: u32 = 0x0040;
pub const MF_FLAG_FINDNEXT: u32 = 0x0080;
pub const MF_FLAG_STATUSBAR_CHECKED: u32 = 0x0100;

pub const REG_IMPORT_OK: i32 = 0;
pub const REG_IMPORT_ERR_HEADER: i32 = -1;
pub const REG_IMPORT_ERR_SYNTAX: i32 = -2;
pub const REG_IMPORT_ERR_CAPACITY: i32 = -3;

pub const REG_MAX_KEYS: usize = 64;
pub const REG_MAX_VALUES_PER_KEY: usize = 32;
pub const REG_MAX_VALUE_DATA: usize = 512;
pub const REG_MAX_FAVORITES: usize = 16;
pub const REG_MAX_HEX_DATA: usize = 512;
pub const REG_EXPORT_LINE_WRAP: usize = 77;

pub const REG_ROOT_HIVE_NAMES: [&str; 5] = [
    "HKEY_CLASSES_ROOT",
    "HKEY_CURRENT_USER",
    "HKEY_LOCAL_MACHINE",
    "HKEY_USERS",
    "HKEY_CURRENT_CONFIG",
];

/* ------------------------------------------------------------------------- */
/* Core data structures                                                      */
/* ------------------------------------------------------------------------- */

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegValue {
    pub name: String,
    pub value_type: u32,
    pub data: Vec<u8>,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegKey {
    pub parent_idx: i32,
    pub name: String,
    pub values: Vec<RegValue>,
    pub is_root_hive: bool,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegStore {
    pub keys: Vec<RegKey>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RegImportResult {
    pub status: i32,
    pub format_version: u32,
    pub keys_created: u32,
    pub keys_deleted: u32,
    pub values_set: u32,
    pub values_deleted: u32,
    pub error_line: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegDwordEditState {
    pub value_name: String,
    pub value: u32,
    pub base: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RegStringEditState {
    pub value_name: String,
    pub value_type: u32,
    pub text: String,
    pub stripped_empty_lines: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RegHexEditState {
    pub value_name: String,
    pub data: Vec<u8>,
    pub caret_idx: usize,
    pub sel_start: usize,
    pub sel_end: usize,
    pub scroll_line: usize,
    pub on_ascii_pane: bool,
    pub high_nibble: bool,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegFindState {
    pub pattern: String,
    pub flags: u32,
    pub cursor_key_idx: i32,
    pub cursor_value_idx: i32,
    pub started: bool,
    pub finished: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RegFindMatch {
    pub found: bool,
    pub key_idx: i32,
    pub value_idx: i32,
    pub match_kind: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegFavorite {
    pub name: String,
    pub key_path: String,
    pub active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RegRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegEditAppState {
    pub store: RegStore,
    pub selected_key_idx: i32,
    pub selected_value_idx: i32,
    pub focus_pane: u32,
    pub status_bar_visible: bool,
    pub splitter_x: i32,
    pub client_width: i32,
    pub client_height: i32,
    pub key_tree_rect: RegRect,
    pub splitter_rect: RegRect,
    pub value_list_rect: RegRect,
    pub status_bar_rect: RegRect,
    pub copied_key_name: String,
    pub favorites: Vec<RegFavorite>,
    pub find: RegFindState,
    pub dword_editor: RegDwordEditState,
    pub string_editor: RegStringEditState,
    pub hex_editor: RegHexEditState,
    pub refresh_count: u32,
    pub menu_flags: u32,
    pub exit_requested: bool,
}

/* ------------------------------------------------------------------------- */
/* ASCII and encoding helpers                                                */
/* ------------------------------------------------------------------------- */

fn reg_str_eq_ci(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

fn reg_str_contains_ci(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.len() > h.len() {
        return false;
    }
    for i in 0..=(h.len() - n.len()) {
        let mut matched = true;
        for j in 0..n.len() {
            if h[i + j].to_ascii_lowercase() != n[j].to_ascii_lowercase() {
                matched = false;
                break;
            }
        }
        if matched {
            return true;
        }
    }
    false
}

fn reg_hex_nibble(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

pub fn reg_encode_sz_utf16le(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((text.len() + 1) * 2);
    for b in text.bytes() {
        if out.len() + 4 > REG_MAX_VALUE_DATA {
            break;
        }
        out.push(b);
        out.push(0x00);
    }
    out.push(0x00);
    out.push(0x00);
    out
}

pub fn reg_decode_sz_utf16le(data: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i + 1 < data.len() {
        let cu = u16::from_le_bytes([data[i], data[i + 1]]);
        if cu == 0 {
            break;
        }
        out.push(if cu <= 0x7F { cu as u8 as char } else { '?' });
        i += 2;
    }
    out
}

pub fn reg_encode_multisz_utf16le(text: &str) -> (Vec<u8>, bool) {
    let mut out = Vec::new();
    let mut stripped = false;
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let start = i;
        while i < bytes.len() && bytes[i] != b'\r' && bytes[i] != b'\n' {
            i += 1;
        }
        let line = &bytes[start..i];
        if i < bytes.len() && bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            i += 2;
        } else if i < bytes.len() && (bytes[i] == b'\r' || bytes[i] == b'\n') {
            i += 1;
        }
        if line.is_empty() {
            stripped = true;
            continue;
        }
        for &b in line {
            if out.len() + 4 > REG_MAX_VALUE_DATA {
                break;
            }
            out.push(b);
            out.push(0x00);
        }
        if out.len() + 4 <= REG_MAX_VALUE_DATA {
            out.push(0x00);
            out.push(0x00);
        }
    }
    if out.len() + 2 <= REG_MAX_VALUE_DATA {
        out.push(0x00);
        out.push(0x00);
    }
    (out, stripped)
}

pub fn reg_decode_multisz_utf16le(data: &[u8], sep: &str) -> String {
    let mut out = String::new();
    let mut first = true;
    let mut i = 0;
    while i + 1 < data.len() {
        let ch = u16::from_le_bytes([data[i], data[i + 1]]);
        if ch == 0 {
            break;
        }
        if !first {
            out.push_str(sep);
        }
        first = false;
        while i + 1 < data.len() {
            let cu = u16::from_le_bytes([data[i], data[i + 1]]);
            i += 2;
            if cu == 0 {
                break;
            }
            out.push(if cu <= 0x7F { cu as u8 as char } else { '?' });
        }
    }
    out
}

pub fn reg_read_u32_le(data: &[u8]) -> u32 {
    if data.len() < 4 {
        return 0;
    }
    u32::from_le_bytes([data[0], data[1], data[2], data[3]])
}

pub fn reg_write_u32_le(value: u32) -> [u8; 4] {
    value.to_le_bytes()
}

fn reg_ansi_to_utf16le_bytes(src: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(src.len() * 2);
    for &b in src {
        if out.len() + 2 > REG_MAX_VALUE_DATA {
            break;
        }
        out.push(b);
        out.push(0x00);
    }
    out
}

fn reg_utf16le_to_ansi_bytes(src: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(src.len() / 2);
    let mut i = 0;
    while i + 1 < src.len() {
        let cu = u16::from_le_bytes([src[i], src[i + 1]]);
        out.push(if cu <= 0xFF { cu as u8 } else { b'?' });
        i += 2;
    }
    out
}

/* ------------------------------------------------------------------------- */
/* Registry Store                                                            */
/* ------------------------------------------------------------------------- */

impl Default for RegStore {
    fn default() -> Self {
        Self::new()
    }
}

impl RegStore {
    pub fn new() -> Self {
        let mut keys = Vec::with_capacity(REG_MAX_KEYS);
        for &hive in &REG_ROOT_HIVE_NAMES {
            keys.push(RegKey {
                parent_idx: -1,
                name: hive.to_string(),
                values: Vec::new(),
                is_root_hive: true,
                active: true,
            });
        }
        Self { keys }
    }

    pub fn find_child(&self, parent_idx: i32, name: &str) -> i32 {
        for (i, k) in self.keys.iter().enumerate() {
            if k.active && k.parent_idx == parent_idx && reg_str_eq_ci(&k.name, name) {
                return i as i32;
            }
        }
        -1
    }

    pub fn find_key(&self, full_path: &str) -> i32 {
        if full_path.is_empty() {
            return -1;
        }
        let trimmed = full_path
            .strip_prefix("My Computer\\")
            .unwrap_or(full_path);
        let mut cur: i32 = -1;
        for seg in trimmed.split('\\') {
            if seg.is_empty() {
                continue;
            }
            let next = self.find_child(cur, seg);
            if next < 0 {
                return -1;
            }
            cur = next;
        }
        cur
    }

    pub fn open_or_create_key(&mut self, full_path: &str) -> (i32, bool) {
        if full_path.is_empty() {
            return (-1, false);
        }
        let trimmed = full_path
            .strip_prefix("My Computer\\")
            .unwrap_or(full_path);
        let mut cur: i32 = -1;
        let mut first_seg = true;
        let mut created_any = false;
        for seg in trimmed.split('\\') {
            if seg.is_empty() {
                continue;
            }
            let mut next = self.find_child(cur, seg);
            if next < 0 {
                if first_seg {
                    return (-1, false);
                }
                let free_idx = self.keys.iter().position(|k| !k.active);
                if let Some(idx) = free_idx {
                    self.keys[idx] = RegKey {
                        parent_idx: cur,
                        name: seg.to_string(),
                        values: Vec::new(),
                        is_root_hive: false,
                        active: true,
                    };
                    next = idx as i32;
                } else {
                    if self.keys.len() >= REG_MAX_KEYS {
                        return (-1, created_any);
                    }
                    next = self.keys.len() as i32;
                    self.keys.push(RegKey {
                        parent_idx: cur,
                        name: seg.to_string(),
                        values: Vec::new(),
                        is_root_hive: false,
                        active: true,
                    });
                }
                created_any = true;
            }
            cur = next;
            first_seg = false;
        }
        (cur, created_any)
    }

    fn deactivate_subtree(&mut self, key_idx: i32) {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() {
            return;
        }
        let children: Vec<i32> = self
            .keys
            .iter()
            .enumerate()
            .filter(|(_, k)| k.active && k.parent_idx == key_idx)
            .map(|(i, _)| i as i32)
            .collect();
        for c in children {
            self.deactivate_subtree(c);
        }
        let k = &mut self.keys[key_idx as usize];
        k.active = false;
        k.values.clear();
    }

    pub fn delete_key(&mut self, key_idx: i32) -> bool {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() {
            return false;
        }
        let k = &self.keys[key_idx as usize];
        if !k.active || k.is_root_hive {
            return false;
        }
        self.deactivate_subtree(key_idx);
        true
    }

    pub fn rename_key(&mut self, key_idx: i32, new_name: &str) -> bool {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() {
            return false;
        }
        if new_name.is_empty() || new_name.contains('\\') {
            return false;
        }
        let (active, is_root, parent) = {
            let k = &self.keys[key_idx as usize];
            (k.active, k.is_root_hive, k.parent_idx)
        };
        if !active || is_root {
            return false;
        }
        let existing = self.find_child(parent, new_name);
        if existing >= 0 && existing != key_idx {
            return false;
        }
        self.keys[key_idx as usize].name = new_name.to_string();
        true
    }

    pub fn build_full_path(&self, key_idx: i32) -> String {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() {
            return String::new();
        }
        if !self.keys[key_idx as usize].active {
            return String::new();
        }
        let mut chain = Vec::new();
        let mut cur = key_idx;
        while cur >= 0 && chain.len() < REG_MAX_KEYS {
            chain.push(cur as usize);
            cur = self.keys[cur as usize].parent_idx;
        }
        let mut out = String::new();
        for &idx in chain.iter().rev() {
            if !out.is_empty() {
                out.push('\\');
            }
            out.push_str(&self.keys[idx].name);
        }
        out
    }

    pub fn find_value(&self, key_idx: i32, value_name: &str) -> i32 {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() {
            return -1;
        }
        let k = &self.keys[key_idx as usize];
        if !k.active {
            return -1;
        }
        for (i, v) in k.values.iter().enumerate() {
            if v.active && reg_str_eq_ci(&v.name, value_name) {
                return i as i32;
            }
        }
        -1
    }

    pub fn set_value(
        &mut self,
        key_idx: i32,
        value_name: &str,
        value_type: u32,
        data: &[u8],
    ) -> i32 {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() {
            return -1;
        }
        if !self.keys[key_idx as usize].active || data.len() > REG_MAX_VALUE_DATA {
            return -1;
        }
        let existing = self.find_value(key_idx, value_name);
        let k = &mut self.keys[key_idx as usize];
        let idx = if existing >= 0 {
            existing as usize
        } else if let Some(slot) = k.values.iter().position(|v| !v.active) {
            slot
        } else {
            if k.values.len() >= REG_MAX_VALUES_PER_KEY {
                return -1;
            }
            k.values.push(RegValue {
                name: String::new(),
                value_type: REG_NONE,
                data: Vec::new(),
                active: false,
            });
            k.values.len() - 1
        };
        k.values[idx] = RegValue {
            name: value_name.to_string(),
            value_type,
            data: data.to_vec(),
            active: true,
        };
        idx as i32
    }

    pub fn delete_value(&mut self, key_idx: i32, value_name: &str) -> bool {
        let idx = self.find_value(key_idx, value_name);
        if idx < 0 {
            return false;
        }
        let v = &mut self.keys[key_idx as usize].values[idx as usize];
        v.active = false;
        v.data.clear();
        true
    }

    pub fn rename_value(&mut self, key_idx: i32, value_idx: i32, new_name: &str) -> bool {
        if key_idx < 0 || (key_idx as usize) >= self.keys.len() || new_name.is_empty() {
            return false;
        }
        let k = &self.keys[key_idx as usize];
        if !k.active || value_idx < 0 || (value_idx as usize) >= k.values.len() {
            return false;
        }
        let v = &k.values[value_idx as usize];
        if !v.active || v.name.is_empty() {
            return false;
        }
        let existing = self.find_value(key_idx, new_name);
        if existing >= 0 && existing != value_idx {
            return false;
        }
        self.keys[key_idx as usize].values[value_idx as usize].name = new_name.to_string();
        true
    }
}

pub fn reg_store_format_value_display(val: Option<&RegValue>) -> String {
    let Some(v) = val else {
        return REGEDIT_VALUE_NOT_SET_LABEL.to_string();
    };
    if !v.active {
        return REGEDIT_VALUE_NOT_SET_LABEL.to_string();
    }
    if v.value_type == REG_SZ || v.value_type == REG_EXPAND_SZ {
        return reg_decode_sz_utf16le(&v.data);
    }
    if v.value_type == REG_MULTI_SZ {
        return reg_decode_multisz_utf16le(&v.data, " ");
    }
    if v.value_type == REG_DWORD {
        if v.data.len() < 4 {
            return "(invalid DWORD (32-bit) value)".to_string();
        }
        let num = reg_read_u32_le(&v.data);
        return format!("0x{num:08x} ({num})");
    }
    if v.data.is_empty() {
        return REGEDIT_ZERO_BINARY_LABEL.to_string();
    }
    let mut out = String::new();
    for (i, &b) in v.data.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/* ------------------------------------------------------------------------- */
/* .reg v4 / v5 Export Serializer                                            */
/* ------------------------------------------------------------------------- */

struct RegOutBuf {
    buf: String,
    col: usize,
}

impl RegOutBuf {
    fn new() -> Self {
        Self {
            buf: String::new(),
            col: 0,
        }
    }

    fn putc(&mut self, c: char) {
        self.buf.push(c);
        if c == '\n' {
            self.col = 0;
        } else if c != '\r' {
            self.col += 1;
        }
    }

    fn puts(&mut self, s: &str) {
        for c in s.chars() {
            self.putc(c);
        }
    }

    fn quoted_escaped(&mut self, s: &str) {
        self.putc('"');
        for c in s.chars() {
            if c == '\\' || c == '"' {
                self.putc('\\');
            }
            self.putc(c);
        }
        self.putc('"');
    }

    fn hex_bytes(&mut self, bytes: &[u8]) {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        for (i, &b) in bytes.iter().enumerate() {
            if i > 0 {
                self.putc(',');
                if self.col >= REG_EXPORT_LINE_WRAP {
                    self.puts("\\\r\n  ");
                }
            }
            self.putc(HEX[(b >> 4) as usize] as char);
            self.putc(HEX[(b & 0x0F) as usize] as char);
        }
    }
}

fn reg_export_key_recursive(
    store: &RegStore,
    key_idx: i32,
    format_version: u32,
    ob: &mut RegOutBuf,
) {
    if key_idx < 0 || (key_idx as usize) >= store.keys.len() {
        return;
    }
    let k = &store.keys[key_idx as usize];
    if !k.active {
        return;
    }
    let full_path = store.build_full_path(key_idx);
    ob.putc('[');
    ob.puts(&full_path);
    ob.puts("]\r\n");

    for v in &k.values {
        if !v.active {
            continue;
        }
        if v.name.is_empty() {
            ob.puts("@=");
        } else {
            ob.quoted_escaped(&v.name);
            ob.putc('=');
        }

        if v.value_type == REG_SZ {
            let decoded = reg_decode_sz_utf16le(&v.data);
            ob.quoted_escaped(&decoded);
            ob.puts("\r\n");
        } else if v.value_type == REG_DWORD && v.data.len() == 4 {
            let num = reg_read_u32_le(&v.data);
            ob.puts(&format!("dword:{num:08x}\r\n"));
        } else if v.value_type == REG_BINARY {
            ob.puts("hex:");
            ob.hex_bytes(&v.data);
            ob.puts("\r\n");
        } else {
            ob.puts(&format!("hex({:x}):", v.value_type));
            if format_version == REG_FORMAT_V4
                && (v.value_type == REG_EXPAND_SZ || v.value_type == REG_MULTI_SZ)
            {
                let ansi = reg_utf16le_to_ansi_bytes(&v.data);
                ob.hex_bytes(&ansi);
            } else {
                ob.hex_bytes(&v.data);
            }
            ob.puts("\r\n");
        }
    }
    ob.puts("\r\n");

    for (i, child) in store.keys.iter().enumerate() {
        if child.active && child.parent_idx == key_idx {
            reg_export_key_recursive(store, i as i32, format_version, ob);
        }
    }
}

pub fn regedit_export_reg(store: &RegStore, root_key_idx: i32, format_version: u32) -> String {
    let mut ob = RegOutBuf::new();
    if format_version == REG_FORMAT_V4 {
        ob.puts(REGEDIT_V4_HEADER);
        ob.puts("\r\n\r\n");
    } else {
        ob.puts(REGEDIT_V5_HEADER);
        ob.puts("\r\n\r\n");
    }
    if root_key_idx < 0 {
        for (i, k) in store.keys.iter().enumerate() {
            if k.active && k.is_root_hive {
                reg_export_key_recursive(store, i as i32, format_version, &mut ob);
            }
        }
    } else {
        reg_export_key_recursive(store, root_key_idx, format_version, &mut ob);
    }
    ob.buf
}

pub fn regedit_encode_utf16le_bom(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + text.len() * 2);
    out.push(0xFF);
    out.push(0xFE);
    for b in text.bytes() {
        out.push(b);
        out.push(0x00);
    }
    out
}

pub fn regedit_decode_reg_bytes(raw: &[u8]) -> String {
    let mut out = String::new();
    if raw.len() >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
        let mut i = 2;
        while i + 1 < raw.len() {
            let cu = u16::from_le_bytes([raw[i], raw[i + 1]]);
            out.push(if cu <= 0x7F { cu as u8 as char } else { '?' });
            i += 2;
        }
    } else {
        let start = if raw.len() >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
            3
        } else {
            0
        };
        for &b in &raw[start..] {
            out.push(b as char);
        }
    }
    out
}

/* ------------------------------------------------------------------------- */
/* .reg v4 / v5 Import Parser                                                */
/* ------------------------------------------------------------------------- */

fn reg_parse_quoted_string<'a>(s: &'a str) -> Option<(String, &'a str)> {
    let bytes = s.as_bytes();
    if bytes.first().copied() != Some(b'"') {
        return None;
    }
    let mut i = 1;
    let mut out = String::new();
    while i < bytes.len() && bytes[i] != b'"' {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 1;
            out.push(bytes[i] as char);
            i += 1;
        } else {
            out.push(bytes[i] as char);
            i += 1;
        }
    }
    if i >= bytes.len() || bytes[i] != b'"' {
        return None;
    }
    Some((out, &s[(i + 1)..]))
}

pub fn regedit_import_reg_text(store: &mut RegStore, text: &str) -> RegImportResult {
    let mut res = RegImportResult {
        status: REG_IMPORT_OK,
        ..Default::default()
    };

    let bytes = text.as_bytes();
    let mut pos = 0;
    let mut line_no: u32 = 0;
    let mut header_seen = false;
    let mut current_key_idx: i32 = -1;

    while pos < bytes.len() {
        let mut line = String::new();
        line_no += 1;

        loop {
            while pos < bytes.len() && bytes[pos] != b'\r' && bytes[pos] != b'\n' {
                line.push(bytes[pos] as char);
                pos += 1;
            }
            if pos < bytes.len() && bytes[pos] == b'\r' && pos + 1 < bytes.len() && bytes[pos + 1] == b'\n' {
                pos += 2;
            } else if pos < bytes.len() && (bytes[pos] == b'\r' || bytes[pos] == b'\n') {
                pos += 1;
            }
            while line.ends_with(' ') || line.ends_with('\t') {
                line.pop();
            }
            if line.ends_with('\\') {
                line.pop();
                line_no += 1;
                while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
                    pos += 1;
                }
                continue;
            }
            break;
        }

        let s = line.trim_start_matches([' ', '\t']);
        if s.is_empty() || s.starts_with(';') {
            continue;
        }

        if !header_seen {
            if s == REGEDIT_V4_HEADER {
                res.format_version = REG_FORMAT_V4;
                header_seen = true;
                continue;
            }
            if s == REGEDIT_V5_HEADER {
                res.format_version = REG_FORMAT_V5;
                header_seen = true;
                continue;
            }
            res.status = REG_IMPORT_ERR_HEADER;
            res.error_line = line_no;
            return res;
        }

        if let Some(rest) = s.strip_prefix('[') {
            let (delete_key, after_dash) = if let Some(r) = rest.strip_prefix('-') {
                (true, r)
            } else {
                (false, rest)
            };
            let Some(close_idx) = after_dash.rfind(']') else {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            };
            let key_path = &after_dash[..close_idx];
            if delete_key {
                let kidx = store.find_key(key_path);
                if kidx >= 0 && store.delete_key(kidx) {
                    res.keys_deleted += 1;
                }
                current_key_idx = -1;
            } else {
                let (kidx, created) = store.open_or_create_key(key_path);
                if kidx < 0 {
                    res.status = REG_IMPORT_ERR_CAPACITY;
                    res.error_line = line_no;
                    return res;
                }
                if created {
                    res.keys_created += 1;
                }
                current_key_idx = kidx;
            }
            continue;
        }

        if current_key_idx < 0 {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        }

        let (val_name, after_name) = if let Some(rest) = s.strip_prefix('@') {
            (String::new(), rest)
        } else if s.starts_with('"') {
            let Some((name, rest)) = reg_parse_quoted_string(s) else {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            };
            (name, rest)
        } else {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        };

        let after_ws = after_name.trim_start_matches([' ', '\t']);
        let Some(after_eq) = after_ws.strip_prefix('=') else {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        };
        let rhs = after_eq.trim_start_matches([' ', '\t']);

        if rhs == "-" {
            if store.delete_value(current_key_idx, &val_name) {
                res.values_deleted += 1;
            }
            continue;
        }

        if rhs.starts_with('"') {
            let Some((str_val, _)) = reg_parse_quoted_string(rhs) else {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            };
            let utf16 = reg_encode_sz_utf16le(&str_val);
            if store.set_value(current_key_idx, &val_name, REG_SZ, &utf16) < 0 {
                res.status = REG_IMPORT_ERR_CAPACITY;
                res.error_line = line_no;
                return res;
            }
            res.values_set += 1;
        } else if let Some(hex_str) = rhs.strip_prefix("dword:") {
            let mut num: u32 = 0;
            let mut digits: u32 = 0;
            for b in hex_str.bytes() {
                let Some(nib) = reg_hex_nibble(b) else {
                    break;
                };
                num = (num << 4) | (nib as u32);
                digits += 1;
            }
            if digits == 0 || digits > 8 {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            }
            let raw = reg_write_u32_le(num);
            if store.set_value(current_key_idx, &val_name, REG_DWORD, &raw) < 0 {
                res.status = REG_IMPORT_ERR_CAPACITY;
                res.error_line = line_no;
                return res;
            }
            res.values_set += 1;
        } else if let Some(mut hex_rest) = rhs.strip_prefix("hex") {
            let mut vtype = REG_BINARY;
            if let Some(after_paren) = hex_rest.strip_prefix('(') {
                let Some(close_p) = after_paren.find(')') else {
                    res.status = REG_IMPORT_ERR_SYNTAX;
                    res.error_line = line_no;
                    return res;
                };
                let type_str = &after_paren[..close_p];
                if type_str.is_empty() {
                    res.status = REG_IMPORT_ERR_SYNTAX;
                    res.error_line = line_no;
                    return res;
                }
                let mut parsed_t: u32 = 0;
                for b in type_str.bytes() {
                    let Some(nib) = reg_hex_nibble(b) else {
                        res.status = REG_IMPORT_ERR_SYNTAX;
                        res.error_line = line_no;
                        return res;
                    };
                    parsed_t = (parsed_t << 4) | (nib as u32);
                }
                vtype = parsed_t;
                hex_rest = &after_paren[(close_p + 1)..];
            }
            let Some(byte_str) = hex_rest.strip_prefix(':') else {
                res.status = REG_IMPORT_ERR_SYNTAX;
                res.error_line = line_no;
                return res;
            };
            let bbytes = byte_str.as_bytes();
            let mut bi = 0;
            let mut parsed = Vec::new();
            while bi < bbytes.len() {
                while bi < bbytes.len() && (bbytes[bi] == b' ' || bbytes[bi] == b'\t' || bbytes[bi] == b',') {
                    bi += 1;
                }
                if bi >= bbytes.len() {
                    break;
                }
                let hi = reg_hex_nibble(bbytes[bi]);
                let lo = if bi + 1 < bbytes.len() {
                    reg_hex_nibble(bbytes[bi + 1])
                } else {
                    None
                };
                let (Some(h), Some(l)) = (hi, lo) else {
                    res.status = REG_IMPORT_ERR_SYNTAX;
                    res.error_line = line_no;
                    return res;
                };
                if parsed.len() < REG_MAX_VALUE_DATA {
                    parsed.push((h << 4) | l);
                }
                bi += 2;
            }
            let final_data = if res.format_version == REG_FORMAT_V4
                && (vtype == REG_EXPAND_SZ || vtype == REG_MULTI_SZ)
            {
                reg_ansi_to_utf16le_bytes(&parsed)
            } else {
                parsed
            };
            if store.set_value(current_key_idx, &val_name, vtype, &final_data) < 0 {
                res.status = REG_IMPORT_ERR_CAPACITY;
                res.error_line = line_no;
                return res;
            }
            res.values_set += 1;
        } else {
            res.status = REG_IMPORT_ERR_SYNTAX;
            res.error_line = line_no;
            return res;
        }
    }

    if !header_seen {
        res.status = REG_IMPORT_ERR_HEADER;
        res.error_line = 1;
    }
    res
}

/* ------------------------------------------------------------------------- */
/* REG_DWORD Editor (EditDwordValueDlgProc)                                  */
/* ------------------------------------------------------------------------- */

impl Default for RegDwordEditState {
    fn default() -> Self {
        Self::new("", 0)
    }
}

impl RegDwordEditState {
    pub fn new(name: &str, value: u32) -> Self {
        let mut ed = Self {
            value_name: name.to_string(),
            value,
            base: DWORD_BASE_HEX,
            text: String::new(),
        };
        ed.format_text();
        ed
    }

    fn format_text(&mut self) {
        if self.base == DWORD_BASE_DEC {
            self.text = format!("{}", self.value);
        } else {
            self.text = format!("{:x}", self.value);
        }
    }

    pub fn parse_text(&mut self, input: &str) -> bool {
        if input.is_empty() {
            self.value = 0;
            self.text.clear();
            return true;
        }
        let mut acc: u64 = 0;
        for b in input.bytes() {
            if self.base == DWORD_BASE_HEX {
                let Some(nib) = reg_hex_nibble(b) else {
                    return false;
                };
                acc = (acc << 4) | (nib as u64);
            } else {
                if !b.is_ascii_digit() {
                    return false;
                }
                acc = acc * 10 + ((b - b'0') as u64);
            }
            if acc > u32::MAX as u64 {
                acc = u32::MAX as u64;
            }
        }
        self.value = acc as u32;
        self.text = input.to_string();
        true
    }

    pub fn set_base(&mut self, new_base: u32) {
        if new_base != DWORD_BASE_HEX && new_base != DWORD_BASE_DEC {
            return;
        }
        if self.base == new_base {
            return;
        }
        let current = self.text.clone();
        self.parse_text(&current);
        self.base = new_base;
        self.format_text();
    }
}

/* ------------------------------------------------------------------------- */
/* REG_SZ / REG_EXPAND_SZ / REG_MULTI_SZ Editor                              */
/* ------------------------------------------------------------------------- */

impl RegStringEditState {
    pub fn from_value(val: &RegValue) -> Self {
        let text = if val.value_type == REG_MULTI_SZ {
            reg_decode_multisz_utf16le(&val.data, "\r\n")
        } else {
            reg_decode_sz_utf16le(&val.data)
        };
        Self {
            value_name: val.name.clone(),
            value_type: val.value_type,
            text,
            stripped_empty_lines: false,
        }
    }

    pub fn commit(&mut self) -> Vec<u8> {
        self.stripped_empty_lines = false;
        if self.value_type == REG_MULTI_SZ {
            let (bytes, stripped) = reg_encode_multisz_utf16le(&self.text);
            self.stripped_empty_lines = stripped;
            bytes
        } else {
            reg_encode_sz_utf16le(&self.text)
        }
    }
}

/* ------------------------------------------------------------------------- */
/* REG_BINARY Hex Editor (RegEdit_HexEdit, 8 bytes/row)                      */
/* ------------------------------------------------------------------------- */

impl RegHexEditState {
    pub fn new(name: &str, data: &[u8]) -> Self {
        let clamped = &data[..data.len().min(REG_MAX_HEX_DATA)];
        Self {
            value_name: name.to_string(),
            data: clamped.to_vec(),
            caret_idx: 0,
            sel_start: 0,
            sel_end: 0,
            scroll_line: 0,
            on_ascii_pane: false,
            high_nibble: true,
            read_only: false,
        }
    }

    fn delete_selection(&mut self) -> bool {
        if self.sel_start == self.sel_end {
            return false;
        }
        let lo = self.sel_start.min(self.sel_end);
        let hi = self.sel_start.max(self.sel_end).min(self.data.len());
        if lo < hi {
            self.data.drain(lo..hi);
            self.caret_idx = lo;
        }
        self.sel_start = self.caret_idx;
        self.sel_end = self.caret_idx;
        self.high_nibble = true;
        true
    }

    fn insert_byte(&mut self, idx: usize, b: u8) -> bool {
        if self.data.len() >= REG_MAX_HEX_DATA || idx > self.data.len() {
            return false;
        }
        self.data.insert(idx, b);
        true
    }

    pub fn on_char(&mut self, ch: char) -> bool {
        if self.read_only || !ch.is_ascii() {
            return false;
        }
        let b = ch as u8;
        if self.on_ascii_pane {
            if !(0x20..=0x7E).contains(&b) {
                return false;
            }
            self.delete_selection();
            if !self.insert_byte(self.caret_idx, b) {
                return false;
            }
            self.caret_idx += 1;
            self.sel_start = self.caret_idx;
            self.sel_end = self.caret_idx;
            self.high_nibble = true;
            return true;
        }

        let Some(nib) = reg_hex_nibble(b) else {
            return false;
        };
        self.delete_selection();
        if self.high_nibble {
            if !self.insert_byte(self.caret_idx, nib << 4) {
                return false;
            }
            self.high_nibble = false;
        } else {
            if self.caret_idx < self.data.len() {
                self.data[self.caret_idx] = (self.data[self.caret_idx] & 0xF0) | nib;
                self.caret_idx += 1;
            }
            self.high_nibble = true;
        }
        self.sel_start = self.caret_idx;
        self.sel_end = self.caret_idx;
        true
    }

    pub fn on_keydown(&mut self, vk: u32) -> bool {
        match vk {
            VK_TAB => {
                self.on_ascii_pane = !self.on_ascii_pane;
                if !self.high_nibble {
                    self.caret_idx += 1;
                    self.high_nibble = true;
                }
                true
            }
            VK_LEFT => {
                if !self.high_nibble {
                    self.high_nibble = true;
                } else if self.caret_idx > 0 {
                    self.caret_idx -= 1;
                }
                self.sel_start = self.caret_idx;
                self.sel_end = self.caret_idx;
                true
            }
            VK_RIGHT => {
                if !self.high_nibble {
                    self.caret_idx += 1;
                    self.high_nibble = true;
                } else if self.caret_idx < self.data.len() {
                    self.caret_idx += 1;
                }
                self.sel_start = self.caret_idx;
                self.sel_end = self.caret_idx;
                true
            }
            VK_UP => {
                self.high_nibble = true;
                self.caret_idx = self.caret_idx.saturating_sub(HEXEDIT_BYTES_PER_ROW);
                self.sel_start = self.caret_idx;
                self.sel_end = self.caret_idx;
                true
            }
            VK_DOWN => {
                self.high_nibble = true;
                self.caret_idx = (self.caret_idx + HEXEDIT_BYTES_PER_ROW).min(self.data.len());
                self.sel_start = self.caret_idx;
                self.sel_end = self.caret_idx;
                true
            }
            VK_HOME => {
                self.caret_idx = (self.caret_idx / HEXEDIT_BYTES_PER_ROW) * HEXEDIT_BYTES_PER_ROW;
                self.high_nibble = true;
                self.sel_start = self.caret_idx;
                self.sel_end = self.caret_idx;
                true
            }
            VK_END => {
                let row_end =
                    ((self.caret_idx / HEXEDIT_BYTES_PER_ROW) + 1) * HEXEDIT_BYTES_PER_ROW;
                self.caret_idx = row_end.min(self.data.len());
                self.high_nibble = true;
                self.sel_start = self.caret_idx;
                self.sel_end = self.caret_idx;
                true
            }
            VK_BACK => {
                if self.read_only {
                    return false;
                }
                if self.delete_selection() {
                    return true;
                }
                if !self.high_nibble && self.caret_idx < self.data.len() {
                    self.data.remove(self.caret_idx);
                    self.high_nibble = true;
                    return true;
                }
                if self.caret_idx > 0 {
                    self.caret_idx -= 1;
                    self.data.remove(self.caret_idx);
                    self.sel_start = self.caret_idx;
                    self.sel_end = self.caret_idx;
                    return true;
                }
                false
            }
            VK_DELETE => {
                if self.read_only {
                    return false;
                }
                if self.delete_selection() {
                    return true;
                }
                if self.caret_idx < self.data.len() {
                    self.data.remove(self.caret_idx);
                    self.high_nibble = true;
                    self.sel_start = self.caret_idx;
                    self.sel_end = self.caret_idx;
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    pub fn format_row(&self, row_idx: usize) -> String {
        let offset = row_idx * HEXEDIT_BYTES_PER_ROW;
        let mut hex_part = String::with_capacity(23);
        let mut asc_part = String::with_capacity(HEXEDIT_BYTES_PER_ROW);
        for i in 0..HEXEDIT_BYTES_PER_ROW {
            if i > 0 {
                hex_part.push(' ');
            }
            let idx = offset + i;
            if idx < self.data.len() {
                let b = self.data[idx];
                hex_part.push_str(&format!("{b:02X}"));
                asc_part.push(if (0x20..=0x7E).contains(&b) {
                    b as char
                } else {
                    '.'
                });
            } else {
                hex_part.push_str("  ");
                asc_part.push(' ');
            }
        }
        format!("{offset:04X}  {hex_part}  {asc_part}")
    }
}

/* ------------------------------------------------------------------------- */
/* Key / Value / Data Find Engine (regfind.c)                                */
/* ------------------------------------------------------------------------- */

impl Default for RegFindState {
    fn default() -> Self {
        Self {
            pattern: String::new(),
            flags: FIND_KEYS | FIND_VALUES | FIND_DATA,
            cursor_key_idx: -1,
            cursor_value_idx: -1,
            started: false,
            finished: false,
        }
    }
}

fn reg_find_text_matches(haystack: &str, pattern: &str, flags: u32) -> bool {
    if (flags & FIND_EXACT) != 0 {
        reg_str_eq_ci(haystack, pattern)
    } else {
        reg_str_contains_ci(haystack, pattern)
    }
}

fn reg_collect_preorder(store: &RegStore, key_idx: i32, order: &mut Vec<i32>) {
    if order.len() >= REG_MAX_KEYS {
        return;
    }
    order.push(key_idx);
    for (i, k) in store.keys.iter().enumerate() {
        if k.active && k.parent_idx == key_idx {
            reg_collect_preorder(store, i as i32, order);
        }
    }
}

pub fn reg_find_init(
    pattern: &str,
    flags: u32,
    start_key_idx: i32,
    start_value_idx: i32,
) -> RegFindState {
    RegFindState {
        pattern: pattern.to_string(),
        flags,
        cursor_key_idx: start_key_idx,
        cursor_value_idx: start_value_idx,
        started: false,
        finished: false,
    }
}

pub fn regedit_find_next(store: &RegStore, fs: &mut RegFindState) -> RegFindMatch {
    let mut m = RegFindMatch {
        found: false,
        key_idx: -1,
        value_idx: -1,
        match_kind: 0,
    };

    if fs.pattern.is_empty() || fs.finished {
        fs.finished = true;
        return m;
    }

    let mut order = Vec::with_capacity(store.keys.len());
    for (i, k) in store.keys.iter().enumerate() {
        if k.active && k.is_root_hive {
            reg_collect_preorder(store, i as i32, &mut order);
        }
    }

    let mut start_pos: usize = 0;
    let mut skip_key_name = false;
    let mut start_val_idx: i32 = 0;

    if fs.cursor_key_idx >= 0 {
        if let Some(pos) = order.iter().position(|&idx| idx == fs.cursor_key_idx) {
            start_pos = pos;
            skip_key_name = true;
            start_val_idx = fs.cursor_value_idx + 1;
        }
    }

    for (oi, &kidx) in order.iter().enumerate().skip(start_pos) {
        let k = &store.keys[kidx as usize];
        let check_key = (oi > start_pos) || !skip_key_name;
        let first_val = if oi == start_pos {
            start_val_idx.max(0) as usize
        } else {
            0
        };

        if check_key && !k.is_root_hive && (fs.flags & FIND_KEYS) != 0 {
            if reg_find_text_matches(&k.name, &fs.pattern, fs.flags) {
                fs.cursor_key_idx = kidx;
                fs.cursor_value_idx = -1;
                fs.started = true;
                m.found = true;
                m.key_idx = kidx;
                m.value_idx = -1;
                m.match_kind = FIND_KEYS;
                return m;
            }
        }

        for (vi, v) in k.values.iter().enumerate().skip(first_val) {
            if !v.active {
                continue;
            }
            if (fs.flags & FIND_VALUES) != 0 && !v.name.is_empty() {
                if reg_find_text_matches(&v.name, &fs.pattern, fs.flags) {
                    fs.cursor_key_idx = kidx;
                    fs.cursor_value_idx = vi as i32;
                    fs.started = true;
                    m.found = true;
                    m.key_idx = kidx;
                    m.value_idx = vi as i32;
                    m.match_kind = FIND_VALUES;
                    return m;
                }
            }
            if (fs.flags & FIND_DATA) != 0 {
                if v.value_type == REG_SZ || v.value_type == REG_EXPAND_SZ {
                    let decoded = reg_decode_sz_utf16le(&v.data);
                    if reg_find_text_matches(&decoded, &fs.pattern, fs.flags) {
                        fs.cursor_key_idx = kidx;
                        fs.cursor_value_idx = vi as i32;
                        fs.started = true;
                        m.found = true;
                        m.key_idx = kidx;
                        m.value_idx = vi as i32;
                        m.match_kind = FIND_DATA;
                        return m;
                    }
                } else if v.value_type == REG_MULTI_SZ {
                    let decoded = reg_decode_multisz_utf16le(&v.data, " ");
                    if reg_find_text_matches(&decoded, &fs.pattern, fs.flags) {
                        fs.cursor_key_idx = kidx;
                        fs.cursor_value_idx = vi as i32;
                        fs.started = true;
                        m.found = true;
                        m.key_idx = kidx;
                        m.value_idx = vi as i32;
                        m.match_kind = FIND_DATA;
                        return m;
                    }
                }
            }
        }
    }

    fs.finished = true;
    m
}

/* ------------------------------------------------------------------------- */
/* RegEdit Main Window State Machine (RegEdit_WndProc)                       */
/* ------------------------------------------------------------------------- */

impl Default for RegEditAppState {
    fn default() -> Self {
        Self::new()
    }
}

impl RegEditAppState {
    pub fn new() -> Self {
        let mut app = Self {
            store: RegStore::new(),
            selected_key_idx: 1, /* HKEY_CURRENT_USER */
            selected_value_idx: -1,
            focus_pane: REGEDIT_PANE_KEYTREE,
            status_bar_visible: true,
            splitter_x: REGEDIT_DEFAULT_SPLITTER_X,
            client_width: 640,
            client_height: 480,
            key_tree_rect: RegRect::default(),
            splitter_rect: RegRect::default(),
            value_list_rect: RegRect::default(),
            status_bar_rect: RegRect::default(),
            copied_key_name: String::new(),
            favorites: Vec::new(),
            find: RegFindState::default(),
            dword_editor: RegDwordEditState::default(),
            string_editor: RegStringEditState::default(),
            hex_editor: RegHexEditState::default(),
            refresh_count: 0,
            menu_flags: 0,
            exit_requested: false,
        };
        app.update_layout();
        app.menu_flags = app.compute_menu_flags();
        app
    }

    fn update_layout(&mut self) {
        let w = self.client_width;
        let h = self.client_height;
        let sb_h = if self.status_bar_visible {
            REGEDIT_STATUSBAR_HEIGHT
        } else {
            0
        };
        let body_h = (h - sb_h).max(0);
        let max_split = (w - REGEDIT_SPLITTER_WIDTH - REGEDIT_MIN_PANE_WIDTH).max(REGEDIT_MIN_PANE_WIDTH);
        let sx = self.splitter_x.clamp(REGEDIT_MIN_PANE_WIDTH, max_split);
        self.splitter_x = sx;

        self.key_tree_rect = RegRect {
            left: 0,
            top: 0,
            right: sx,
            bottom: body_h,
        };
        self.splitter_rect = RegRect {
            left: sx,
            top: 0,
            right: sx + REGEDIT_SPLITTER_WIDTH,
            bottom: body_h,
        };
        self.value_list_rect = RegRect {
            left: sx + REGEDIT_SPLITTER_WIDTH,
            top: 0,
            right: w,
            bottom: body_h,
        };
        self.status_bar_rect = RegRect {
            left: 0,
            top: body_h,
            right: w,
            bottom: h,
        };
    }

    fn compute_menu_flags(&self) -> u32 {
        let mut flags = 0u32;
        if self.status_bar_visible {
            flags |= MF_FLAG_STATUSBAR_CHECKED;
        }
        if !self.find.pattern.is_empty() {
            flags |= MF_FLAG_FINDNEXT;
        }
        if self.selected_key_idx >= 0 && (self.selected_key_idx as usize) < self.store.keys.len() {
            let k = &self.store.keys[self.selected_key_idx as usize];
            if k.active {
                flags |= MF_FLAG_NEW_KEY | MF_FLAG_NEW_VALUE | MF_FLAG_COPYKEYNAME;
                if self.focus_pane == REGEDIT_PANE_KEYTREE {
                    if !k.is_root_hive {
                        flags |= MF_FLAG_DELETE | MF_FLAG_RENAME;
                    }
                } else if self.selected_value_idx >= 0
                    && (self.selected_value_idx as usize) < k.values.len()
                    && k.values[self.selected_value_idx as usize].active
                {
                    flags |= MF_FLAG_MODIFY | MF_FLAG_MODIFY_BINARY | MF_FLAG_DELETE;
                    if !k.values[self.selected_value_idx as usize].name.is_empty() {
                        flags |= MF_FLAG_RENAME;
                    }
                }
            }
        }
        flags
    }

    fn unique_child_name(&self, parent_idx: i32, base: &str) -> String {
        for n in 1..1000u32 {
            let candidate = format!("{base} #{n}");
            if self.store.find_child(parent_idx, &candidate) < 0 {
                return candidate;
            }
        }
        base.to_string()
    }

    fn unique_value_name(&self, key_idx: i32, base: &str) -> String {
        for n in 1..1000u32 {
            let candidate = format!("{base} #{n}");
            if self.store.find_value(key_idx, &candidate) < 0 {
                return candidate;
            }
        }
        base.to_string()
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: u32, lparam: i32) -> i32 {
        match msg {
            WM_CREATE => {
                *self = Self::new();
                0
            }
            WM_SIZE => {
                self.client_width = ((lparam as u32) & 0xFFFF) as i32;
                self.client_height = (((lparam as u32) >> 16) & 0xFFFF) as i32;
                self.update_layout();
                0
            }
            WM_INITMENUPOPUP => {
                self.menu_flags = self.compute_menu_flags();
                self.menu_flags as i32
            }
            WM_KEYDOWN => match wparam {
                VK_F3 => self.wnd_proc(WM_COMMAND, ID_FINDNEXT, 0),
                VK_F5 => self.wnd_proc(WM_COMMAND, ID_REFRESH, 0),
                VK_TAB | VK_F6 => self.wnd_proc(WM_COMMAND, ID_CYCLEFOCUS, 0),
                VK_DELETE => self.wnd_proc(WM_COMMAND, ID_DELETE, 0),
                _ => 0,
            },
            WM_CLOSE => {
                self.exit_requested = true;
                0
            }
            WM_COMMAND => {
                let cmd = wparam & 0xFFFF;
                match cmd {
                    ID_EXIT => {
                        self.exit_requested = true;
                        1
                    }
                    ID_STATUSBAR => {
                        self.status_bar_visible = !self.status_bar_visible;
                        self.update_layout();
                        1
                    }
                    ID_CYCLEFOCUS => {
                        self.focus_pane = if self.focus_pane == REGEDIT_PANE_KEYTREE {
                            REGEDIT_PANE_VALUELIST
                        } else {
                            REGEDIT_PANE_KEYTREE
                        };
                        1
                    }
                    ID_REFRESH => {
                        self.refresh_count += 1;
                        1
                    }
                    ID_COPYKEYNAME => {
                        if self.selected_key_idx >= 0 {
                            self.copied_key_name = self.store.build_full_path(self.selected_key_idx);
                            1
                        } else {
                            0
                        }
                    }
                    ID_NEWKEY => {
                        if self.selected_key_idx >= 0 {
                            let child_name = self.unique_child_name(self.selected_key_idx, "New Key");
                            let parent_path = self.store.build_full_path(self.selected_key_idx);
                            let full_path = format!("{parent_path}\\{child_name}");
                            let (nk, _) = self.store.open_or_create_key(&full_path);
                            if nk >= 0 {
                                self.selected_key_idx = nk;
                                self.selected_value_idx = -1;
                                return 1;
                            }
                        }
                        0
                    }
                    ID_NEWSTRINGVALUE
                    | ID_NEWBINARYVALUE
                    | ID_NEWDWORDVALUE
                    | ID_NEWMULTSZVALUE
                    | ID_NEWEXPSZVALUE => {
                        if self.selected_key_idx >= 0 {
                            let vname = self.unique_value_name(self.selected_key_idx, "New Value");
                            let (vtype, init_data): (u32, &[u8]) = match cmd {
                                ID_NEWBINARYVALUE => (REG_BINARY, &[]),
                                ID_NEWDWORDVALUE => (REG_DWORD, &[0, 0, 0, 0]),
                                ID_NEWMULTSZVALUE => (REG_MULTI_SZ, &[0, 0]),
                                ID_NEWEXPSZVALUE => (REG_EXPAND_SZ, &[0, 0]),
                                _ => (REG_SZ, &[0, 0]),
                            };
                            let vidx = self.store.set_value(
                                self.selected_key_idx,
                                &vname,
                                vtype,
                                init_data,
                            );
                            if vidx >= 0 {
                                self.selected_value_idx = vidx;
                                self.focus_pane = REGEDIT_PANE_VALUELIST;
                                return 1;
                            }
                        }
                        0
                    }
                    ID_DELETE => {
                        if self.focus_pane == REGEDIT_PANE_VALUELIST && self.selected_value_idx >= 0 {
                            let k = &mut self.store.keys[self.selected_key_idx as usize];
                            if (self.selected_value_idx as usize) < k.values.len()
                                && k.values[self.selected_value_idx as usize].active
                            {
                                k.values[self.selected_value_idx as usize].active = false;
                                self.selected_value_idx = -1;
                                return 1;
                            }
                        } else if self.focus_pane == REGEDIT_PANE_KEYTREE && self.selected_key_idx >= 0 {
                            let parent = self.store.keys[self.selected_key_idx as usize].parent_idx;
                            if self.store.delete_key(self.selected_key_idx) {
                                self.selected_key_idx = parent;
                                self.selected_value_idx = -1;
                                return 1;
                            }
                        }
                        0
                    }
                    ID_MODIFY | ID_MODIFYBINARY => {
                        if self.selected_key_idx >= 0 && self.selected_value_idx >= 0 {
                            let k = &self.store.keys[self.selected_key_idx as usize];
                            if (self.selected_value_idx as usize) < k.values.len()
                                && k.values[self.selected_value_idx as usize].active
                            {
                                let v = &k.values[self.selected_value_idx as usize];
                                if cmd == ID_MODIFYBINARY || v.value_type == REG_BINARY {
                                    self.hex_editor = RegHexEditState::new(&v.name, &v.data);
                                } else if v.value_type == REG_DWORD {
                                    self.dword_editor =
                                        RegDwordEditState::new(&v.name, reg_read_u32_le(&v.data));
                                } else {
                                    self.string_editor = RegStringEditState::from_value(v);
                                }
                                return 1;
                            }
                        }
                        0
                    }
                    ID_FINDNEXT => {
                        let m = regedit_find_next(&self.store, &mut self.find);
                        if m.found {
                            self.selected_key_idx = m.key_idx;
                            self.selected_value_idx = m.value_idx;
                            self.focus_pane = if m.value_idx >= 0 {
                                REGEDIT_PANE_VALUELIST
                            } else {
                                REGEDIT_PANE_KEYTREE
                            };
                            1
                        } else {
                            0
                        }
                    }
                    ID_ADDTOFAVORITES => {
                        if self.selected_key_idx >= 0 && self.favorites.len() < REG_MAX_FAVORITES {
                            let name = self.store.keys[self.selected_key_idx as usize].name.clone();
                            let key_path = self.store.build_full_path(self.selected_key_idx);
                            self.favorites.push(RegFavorite {
                                name,
                                key_path,
                                active: true,
                            });
                            1
                        } else {
                            0
                        }
                    }
                    ID_REMOVEFAVORITE => {
                        if self.favorites.pop().is_some() {
                            1
                        } else {
                            0
                        }
                    }
                    _ => 0,
                }
            }
            _ => 0,
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_hives_and_key_operations() {
        let mut store = RegStore::new();
        assert_eq!(store.keys.len(), 5);
        let hkcu = store.find_key("HKEY_CURRENT_USER");
        assert_eq!(hkcu, 1);
        assert_eq!(store.find_key("My Computer\\hkey_current_user"), 1);

        // Root hives cannot be deleted or renamed.
        assert!(!store.delete_key(hkcu));
        assert!(!store.rename_key(hkcu, "Other"));

        let (k, created) = store.open_or_create_key("HKEY_CURRENT_USER\\Software\\VibeOS\\Test");
        assert!(created);
        assert!(k > 0);
        assert_eq!(store.build_full_path(k), "HKEY_CURRENT_USER\\Software\\VibeOS\\Test");

        // Case-insensitive lookup.
        assert_eq!(store.find_key("hkey_current_user\\software\\vibeos\\test"), k);

        // Rename key and verify path updates.
        assert!(store.rename_key(k, "Renamed"));
        assert_eq!(store.build_full_path(k), "HKEY_CURRENT_USER\\Software\\VibeOS\\Renamed");

        // Recursive delete of parent removes descendants too.
        let parent = store.find_key("HKEY_CURRENT_USER\\Software\\VibeOS");
        assert!(store.delete_key(parent));
        assert_eq!(store.find_key("HKEY_CURRENT_USER\\Software\\VibeOS\\Renamed"), -1);
    }

    #[test]
    fn reg_v5_export_import_roundtrip_and_utf16le_bom() {
        let mut store = RegStore::new();
        let (k, _) = store.open_or_create_key("HKEY_CURRENT_USER\\Software\\Demo");
        let sz = reg_encode_sz_utf16le("C:\\Program Files\\App \"v1\"");
        store.set_value(k, "", REG_SZ, &sz);
        store.set_value(k, "Count", REG_DWORD, &reg_write_u32_le(0x0000_002A));
        let bin: Vec<u8> = (0u8..32u8).collect();
        store.set_value(k, "Blob", REG_BINARY, &bin);
        let exp = reg_encode_sz_utf16le("%SystemRoot%\\System32");
        store.set_value(k, "Path", REG_EXPAND_SZ, &exp);
        let (multi, stripped) = reg_encode_multisz_utf16le("one\r\ntwo\r\n");
        assert!(!stripped);
        store.set_value(k, "Lines", REG_MULTI_SZ, &multi);

        let exported = regedit_export_reg(&store, k, REG_FORMAT_V5);
        assert!(exported.starts_with("Windows Registry Editor Version 5.00\r\n\r\n"));
        assert!(exported.contains("[HKEY_CURRENT_USER\\Software\\Demo]\r\n"));
        assert!(exported.contains("@=\"C:\\\\Program Files\\\\App \\\"v1\\\"\"\r\n"));
        assert!(exported.contains("\"Count\"=dword:0000002a\r\n"));
        assert!(exported.contains("hex(2):"));
        assert!(exported.contains("hex(7):"));
        // 32-byte binary value wraps across lines with backslash continuation.
        assert!(exported.contains("\\\r\n  "));

        // Wrap in UTF-16LE BOM and decode back.
        let bom_bytes = regedit_encode_utf16le_bom(&exported);
        assert_eq!(&bom_bytes[0..2], &[0xFF, 0xFE]);
        let decoded_text = regedit_decode_reg_bytes(&bom_bytes);
        assert_eq!(decoded_text, exported);

        let mut store2 = RegStore::new();
        let res = regedit_import_reg_text(&mut store2, &decoded_text);
        assert_eq!(res.status, REG_IMPORT_OK);
        assert_eq!(res.format_version, REG_FORMAT_V5);
        assert_eq!(res.values_set, 5);

        let k2 = store2.find_key("HKEY_CURRENT_USER\\Software\\Demo");
        let v_def = &store2.keys[k2 as usize].values[store2.find_value(k2, "") as usize];
        assert_eq!(reg_decode_sz_utf16le(&v_def.data), "C:\\Program Files\\App \"v1\"");
        let v_cnt = &store2.keys[k2 as usize].values[store2.find_value(k2, "Count") as usize];
        assert_eq!(reg_read_u32_le(&v_cnt.data), 42);
        let v_blob = &store2.keys[k2 as usize].values[store2.find_value(k2, "Blob") as usize];
        assert_eq!(v_blob.data, bin);
        let v_lines = &store2.keys[k2 as usize].values[store2.find_value(k2, "Lines") as usize];
        assert_eq!(reg_decode_multisz_utf16le(&v_lines.data, "|"), "one|two");
    }

    #[test]
    fn reg_v4_ansi_expand_and_deletions() {
        let mut store = RegStore::new();
        let (k, _) = store.open_or_create_key("HKEY_LOCAL_MACHINE\\Software\\Legacy");
        let exp = reg_encode_sz_utf16le("%WINDIR%");
        store.set_value(k, "Dir", REG_EXPAND_SZ, &exp);

        let v4_text = regedit_export_reg(&store, k, REG_FORMAT_V4);
        assert!(v4_text.starts_with("REGEDIT4\r\n\r\n"));
        // v4 encodes REG_EXPAND_SZ as single-byte ANSI hex(2):
        assert!(v4_text.contains("\"Dir\"=hex(2):25,57,49,4e,44,49,52,25,00\r\n"));

        let mut store2 = RegStore::new();
        let res = regedit_import_reg_text(&mut store2, &v4_text);
        assert_eq!(res.status, REG_IMPORT_OK);
        assert_eq!(res.format_version, REG_FORMAT_V4);
        let k2 = store2.find_key("HKEY_LOCAL_MACHINE\\Software\\Legacy");
        let v_dir = &store2.keys[k2 as usize].values[store2.find_value(k2, "Dir") as usize];
        assert_eq!(reg_decode_sz_utf16le(&v_dir.data), "%WINDIR%");

        // Test value deletion (=-) and key deletion ([-...]).
        let del_script = "REGEDIT4\r\n\r\n; remove value then key\r\n[HKEY_LOCAL_MACHINE\\Software\\Legacy]\r\n\"Dir\"=-\r\n[-HKEY_LOCAL_MACHINE\\Software\\Legacy]\r\n";
        let res2 = regedit_import_reg_text(&mut store2, del_script);
        assert_eq!(res2.status, REG_IMPORT_OK);
        assert_eq!(res2.values_deleted, 1);
        assert_eq!(res2.keys_deleted, 1);
        assert_eq!(store2.find_key("HKEY_LOCAL_MACHINE\\Software\\Legacy"), -1);

        // Invalid header fails cleanly.
        let bad = regedit_import_reg_text(&mut store2, "NOT A REG FILE\r\n");
        assert_eq!(bad.status, REG_IMPORT_ERR_HEADER);
    }

    #[test]
    fn dword_and_string_editors() {
        let mut dw = RegDwordEditState::new("Flags", 255);
        assert_eq!(dw.base, DWORD_BASE_HEX);
        assert_eq!(dw.text, "ff");

        dw.set_base(DWORD_BASE_DEC);
        assert_eq!(dw.text, "255");
        assert!(dw.parse_text("4096"));
        dw.set_base(DWORD_BASE_HEX);
        assert_eq!(dw.text, "1000");
        assert!(!dw.parse_text("zzzz"));
        assert!(dw.parse_text(""));
        assert_eq!(dw.value, 0);

        let val = RegValue {
            name: "List".to_string(),
            value_type: REG_MULTI_SZ,
            data: reg_encode_multisz_utf16le("alpha\r\nbeta").0,
            active: true,
        };
        let mut se = RegStringEditState::from_value(&val);
        assert_eq!(se.text, "alpha\r\nbeta");
        se.text = "alpha\r\n\r\ngamma".to_string();
        let committed = se.commit();
        assert!(se.stripped_empty_lines);
        assert_eq!(reg_decode_multisz_utf16le(&committed, ","), "alpha,gamma");
    }

    #[test]
    fn hex_editor_nibble_ascii_and_formatting() {
        let mut hx = RegHexEditState::new("BinVal", &[0x41, 0x42, 0x00]);
        assert_eq!(hx.format_row(0), "0000  41 42 00                 AB.     ");

        // Type 'D' then 'E' in hex pane at offset 0 -> inserts 0xDE.
        assert!(hx.on_char('d'));
        assert!(!hx.high_nibble);
        assert!(hx.on_char('E'));
        assert!(hx.high_nibble);
        assert_eq!(hx.data, vec![0xDE, 0x41, 0x42, 0x00]);
        assert_eq!(hx.caret_idx, 1);

        // Switch to ASCII pane with Tab and type '!'.
        assert!(hx.on_keydown(VK_TAB));
        assert!(hx.on_ascii_pane);
        assert!(hx.on_char('!'));
        assert_eq!(hx.data, vec![0xDE, b'!', 0x41, 0x42, 0x00]);

        // Backspace deletes '!' and Delete removes 0x41.
        assert!(hx.on_keydown(VK_BACK));
        assert_eq!(hx.data, vec![0xDE, 0x41, 0x42, 0x00]);
        assert!(hx.on_keydown(VK_DELETE));
        assert_eq!(hx.data, vec![0xDE, 0x42, 0x00]);

        // Selection delete.
        hx.sel_start = 0;
        hx.sel_end = 2;
        assert!(hx.on_keydown(VK_DELETE));
        assert_eq!(hx.data, vec![0x00]);
    }

    #[test]
    fn find_engine_keys_values_and_data() {
        let mut store = RegStore::new();
        let (k1, _) = store.open_or_create_key("HKEY_CURRENT_USER\\Software\\TargetApp");
        store.set_value(k1, "TargetVal", REG_DWORD, &reg_write_u32_le(7));
        let (k2, _) = store.open_or_create_key("HKEY_CURRENT_USER\\Software\\Other");
        store.set_value(k2, "Caption", REG_SZ, &reg_encode_sz_utf16le("My Target String"));

        let mut fs = reg_find_init("target", FIND_KEYS | FIND_VALUES | FIND_DATA, -1, -1);
        let m1 = regedit_find_next(&store, &mut fs);
        assert!(m1.found && m1.key_idx == k1 && m1.value_idx == -1 && m1.match_kind == FIND_KEYS);

        let m2 = regedit_find_next(&store, &mut fs);
        assert!(m2.found && m2.key_idx == k1 && m2.value_idx == 0 && m2.match_kind == FIND_VALUES);

        let m3 = regedit_find_next(&store, &mut fs);
        assert!(m3.found && m3.key_idx == k2 && m3.value_idx == 0 && m3.match_kind == FIND_DATA);

        let m4 = regedit_find_next(&store, &mut fs);
        assert!(!m4.found);
        assert!(fs.finished);

        // Exact match only matches full value/key/data.
        let mut fs_exact = reg_find_init("TargetApp", FIND_KEYS | FIND_EXACT, -1, -1);
        let me = regedit_find_next(&store, &mut fs_exact);
        assert!(me.found && me.key_idx == k1);
        assert!(!regedit_find_next(&store, &mut fs_exact).found);
    }

    #[test]
    fn wnd_proc_layout_menus_and_commands() {
        let mut app = RegEditAppState::new();
        app.wnd_proc(WM_SIZE, 0, (600 << 16) | 800);
        assert_eq!(app.key_tree_rect.right, REGEDIT_DEFAULT_SPLITTER_X);
        assert_eq!(app.value_list_rect.left, REGEDIT_DEFAULT_SPLITTER_X + REGEDIT_SPLITTER_WIDTH);
        assert_eq!(app.value_list_rect.right, 800);
        assert_eq!(app.status_bar_rect.top, 600 - REGEDIT_STATUSBAR_HEIGHT);

        // Create new key, copy key name, add DWORD value, modify it.
        assert_eq!(app.wnd_proc(WM_COMMAND, ID_NEWKEY, 0), 1);
        assert_eq!(app.wnd_proc(WM_COMMAND, ID_COPYKEYNAME, 0), 1);
        assert_eq!(app.copied_key_name, "HKEY_CURRENT_USER\\New Key #1");

        assert_eq!(app.wnd_proc(WM_COMMAND, ID_NEWDWORDVALUE, 0), 1);
        assert_eq!(app.focus_pane, REGEDIT_PANE_VALUELIST);
        let flags = app.wnd_proc(WM_INITMENUPOPUP, 0, 0) as u32;
        assert_ne!(flags & MF_FLAG_MODIFY, 0);
        assert_ne!(flags & MF_FLAG_MODIFY_BINARY, 0);
        assert_ne!(flags & MF_FLAG_DELETE, 0);
        assert_ne!(flags & MF_FLAG_RENAME, 0);

        assert_eq!(app.wnd_proc(WM_COMMAND, ID_MODIFY, 0), 1);
        assert_eq!(app.dword_editor.value_name, "New Value #1");

        // Display format check.
        let k = &app.store.keys[app.selected_key_idx as usize];
        let v = &k.values[app.selected_value_idx as usize];
        assert_eq!(reg_store_format_value_display(Some(v)), "0x00000000 (0)");

        // Favorites & refresh & status bar toggle & exit.
        assert_eq!(app.wnd_proc(WM_COMMAND, ID_ADDTOFAVORITES, 0), 1);
        assert_eq!(app.favorites.len(), 1);
        assert_eq!(app.wnd_proc(WM_KEYDOWN, VK_F5, 0), 1);
        assert_eq!(app.refresh_count, 1);
        assert_eq!(app.wnd_proc(WM_COMMAND, ID_STATUSBAR, 0), 1);
        assert!(!app.status_bar_visible);
        assert_eq!(app.wnd_proc(WM_COMMAND, ID_EXIT, 0), 1);
        assert!(app.exit_requested);
    }
}
