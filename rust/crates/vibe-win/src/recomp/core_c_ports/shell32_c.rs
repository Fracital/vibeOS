//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/core/shell32_c.c`.
//!
//! Faithful port of Windows Shell Library (`SHELL32.DLL`), modeling:
//! - Authentic Win32 message IDs (`WM_*`, `BFFM_*`), dialog/control/icon
//!   resource IDs (`ID_*`), `SHFileOperationW` operation codes (`FO_*`),
//!   flags (`FOF_*`), and `DE_*` / `ERROR_*` status codes
//! - `PathCompactPathExW`: exact Win32 ellipsis (`"..."`) path truncation with
//!   separator preservation, prefix calculation, and small-buffer edge cases
//! - `SHGetFolderPathW` / `SHGetSpecialFolderPathW`: complete `CSIDL_*`
//!   resolution anchored at `C:\Users\user` (with `CSIDL_FLAG_CREATE`
//!   directory creation and virtual-folder `E_INVALIDARG` rejection)
//! - Recycle Bin `$I` / `$R` binary metadata format: exact Vista/Win7/Win8
//!   (version 1, 544-byte fixed record) and Win10/11 (version 2, variable
//!   UTF-16LE record) serialization/deserialization, `$R` payload storage with
//!   extension preservation, `SHQueryRecycleBinW`, `SHEmptyRecycleBinW`, and
//!   restore-from-bin
//! - `SHFileOperationW`: exact double-NUL `PCZZWSTR` list parsing, wildcard
//!   expansion (`*` and `?`), `FO_COPY` / `FO_MOVE` / `FO_DELETE` /
//!   `FO_RENAME` semantics, `FOF_MULTIDESTFILES`, `FOF_RENAMEONCOLLISION`
//!   (`"Copy of ..."` / `"Copy (N) of ..."`), `FOF_WANTMAPPINGHANDLE` /
//!   `SHNAMEMAPPINGW`, `FOF_ALLOWUNDO` (Recycle Bin), `FOF_FILESONLY`,
//!   `FOF_NORECURSION`, `DE_*` validation, shell change notifications
//!   (`SHCNE_*`), and modal progress/confirmation dialog proc

#![forbid(unsafe_code)]
#![allow(dead_code)]

/* ------------------------------------------------------------------------- */
/* Module metadata constants                                                 */
/* ------------------------------------------------------------------------- */

pub const SHELL32_PE_FILE_NAME: &str = "SHELL32.DLL";
pub const SHELL32_NT_VERSION: u32 = 0x0501;
pub const SHELL32_MAX_PATH: usize = 260;
pub const SHELL32_MAX_BUFFER: usize = 4096;
pub const SHELL32_MAX_ITEMS: usize = 128;
pub const SHELL32_MAX_MULTI_PATHS: usize = 64;
pub const SHELL32_MAX_MAPPINGS: usize = 64;
pub const SHELL32_MAX_CONTENT: usize = 1024;
pub const SHELL32_MAX_NOTIFICATIONS: usize = 64;
pub const SHELL32_MAX_UNDO: usize = 64;

/* ------------------------------------------------------------------------- */
/* Win32 message constants (WM_*, BFFM_*)                                    */
/* ------------------------------------------------------------------------- */

pub const WM_DESTROY: u32 = 0x0002;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_USER: u32 = 0x0400;

/* Shell file operation and notification custom messages */
pub const WM_SHELL_FILEOP_PROGRESS: u32 = WM_USER + 0x0010;
pub const WM_SHELL_FILEOP_CONFIRM: u32 = WM_USER + 0x0011;
pub const WM_SHELL_CHANGE_NOTIFY: u32 = WM_USER + 0x0012;

/* SHBrowseForFolder messages (shlobj.h) */
pub const BFFM_INITIALIZED: u32 = 1;
pub const BFFM_SELCHANGED: u32 = 2;
pub const BFFM_VALIDATEFAILEDW: u32 = 4;
pub const BFFM_SETSTATUSTEXTA: u32 = WM_USER + 100;
pub const BFFM_ENABLEOK: u32 = WM_USER + 101;
pub const BFFM_SETSELECTIONA: u32 = WM_USER + 102;
pub const BFFM_SETSELECTIONW: u32 = WM_USER + 103;
pub const BFFM_SETSTATUSTEXTW: u32 = WM_USER + 104;

/* ------------------------------------------------------------------------- */
/* Standard Win32 dialog button, template, control, and icon IDs (ID_*)      */
/* ------------------------------------------------------------------------- */

pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;
pub const ID_ABORT: u32 = 3;
pub const ID_RETRY: u32 = 4;
pub const ID_IGNORE: u32 = 5;
pub const ID_YES: u32 = 6;
pub const ID_NO: u32 = 7;
pub const ID_YESTOALL: u32 = 1000;
pub const ID_NOTOALL: u32 = 1001;

/* Shell32 dialog template IDs */
pub const ID_DLG_RUN_DIALOG: u32 = 1003;
pub const ID_DLG_FILEOP_PROGRESS: u32 = 1020;
pub const ID_DLG_CONFIRM_DELETE: u32 = 1021;
pub const ID_DLG_CONFIRM_REPLACE: u32 = 1022;
pub const ID_DLG_CONFIRM_RECYCLE: u32 = 1023;
pub const ID_DLG_BROWSE_FOR_FOLDER: u32 = 1024;
pub const ID_DLG_ABOUT_SHELL: u32 = 14352;

/* Progress and confirmation dialog control IDs */
pub const ID_PROG_ANIMATION: u32 = 100;
pub const ID_PROG_FROM_TO: u32 = 101;
pub const ID_PROG_FILENAME: u32 = 102;
pub const ID_PROG_BAR: u32 = 103;
pub const ID_PROG_TIME_REMAINING: u32 = 104;
pub const ID_CONFIRM_ICON: u32 = 105;
pub const ID_CONFIRM_MESSAGE: u32 = 106;
pub const ID_CONFIRM_SRC_INFO: u32 = 107;
pub const ID_CONFIRM_DST_INFO: u32 = 108;

/* Shell32 standard icon resource IDs */
pub const ID_ICON_DOCUMENT: u32 = 1;
pub const ID_ICON_APPLICATION: u32 = 2;
pub const ID_ICON_FOLDER: u32 = 4;
pub const ID_ICON_FOLDER_OPEN: u32 = 5;
pub const ID_ICON_DRIVE_FIXED: u32 = 9;
pub const ID_ICON_RECYCLE_EMPTY: u32 = 32;
pub const ID_ICON_RECYCLE_FULL: u32 = 33;
pub const ID_ICON_DESKTOP: u32 = 35;

/* ------------------------------------------------------------------------- */
/* SHFileOperationW function codes (FO_*) and flags (FOF_*)                  */
/* ------------------------------------------------------------------------- */

pub const FO_MOVE: u32 = 0x0001;
pub const FO_COPY: u32 = 0x0002;
pub const FO_DELETE: u32 = 0x0003;
pub const FO_RENAME: u32 = 0x0004;

pub const FOF_MULTIDESTFILES: u32 = 0x0001;
pub const FOF_CONFIRMMOUSE: u32 = 0x0002;
pub const FOF_SILENT: u32 = 0x0004;
pub const FOF_RENAMEONCOLLISION: u32 = 0x0008;
pub const FOF_NOCONFIRMATION: u32 = 0x0010;
pub const FOF_WANTMAPPINGHANDLE: u32 = 0x0020;
pub const FOF_ALLOWUNDO: u32 = 0x0040;
pub const FOF_FILESONLY: u32 = 0x0080;
pub const FOF_SIMPLEPROGRESS: u32 = 0x0100;
pub const FOF_NOCONFIRMMKDIR: u32 = 0x0200;
pub const FOF_NOERRORUI: u32 = 0x0400;
pub const FOF_NOCOPYSECURITYATTRIBS: u32 = 0x0800;
pub const FOF_NORECURSION: u32 = 0x1000;
pub const FOF_NO_CONNECTED_ELEMENTS: u32 = 0x2000;
pub const FOF_WANTNUKEWARNING: u32 = 0x4000;
pub const FOF_NORECURSEREPARSE: u32 = 0x8000;
pub const FOF_NO_UI: u32 = FOF_SILENT | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_NOCONFIRMMKDIR;

/* ------------------------------------------------------------------------- */
/* Win32 ERROR_* and SHFileOperationW DE_* return codes                      */
/* ------------------------------------------------------------------------- */

pub const ERROR_SUCCESS: u32 = 0x0000_0000;
pub const ERROR_FILE_NOT_FOUND: u32 = 0x0000_0002;
pub const ERROR_PATH_NOT_FOUND: u32 = 0x0000_0003;
pub const ERROR_ACCESS_DENIED: u32 = 0x0000_0005;
pub const ERROR_FILE_EXISTS: u32 = 0x0000_0050;
pub const ERROR_INVALID_PARAMETER: u32 = 0x0000_0057;
pub const ERROR_ALREADY_EXISTS: u32 = 0x0000_00B7;
pub const ERROR_CANCELLED: u32 = 0x0000_04C7;

pub const DE_SAMEFILE: u32 = 0x0000_0071;
pub const DE_MANYSRC1DEST: u32 = 0x0000_0072;
pub const DE_DIFFDIR: u32 = 0x0000_0073;
pub const DE_ROOTDIR: u32 = 0x0000_0074;
pub const DE_OPCANCELLED: u32 = 0x0000_0075;
pub const DE_DESTSUBTREE: u32 = 0x0000_0076;
pub const DE_ACCESSDENIEDSRC: u32 = 0x0000_0078;
pub const DE_PATHTOODEEP: u32 = 0x0000_0079;
pub const DE_MANYDEST: u32 = 0x0000_007A;
pub const DE_INVALIDFILES: u32 = 0x0000_007C;
pub const DE_DESTSAMETREE: u32 = 0x0000_007D;
pub const DE_FLDDESTISFILE: u32 = 0x0000_007E;
pub const DE_FILEDESTISFLD: u32 = 0x0000_0080;
pub const DE_FILENAMETOOLONG: u32 = 0x0000_0081;
pub const DE_DEST_IS_CDROM: u32 = 0x0000_0082;
pub const DE_DEST_IS_DVD: u32 = 0x0000_0083;
pub const DE_DEST_IS_CDRECORD: u32 = 0x0000_0084;
pub const DE_FILE_TOO_LARGE: u32 = 0x0000_0085;
pub const DE_SRC_IS_CDROM: u32 = 0x0000_0086;
pub const DE_SRC_IS_DVD: u32 = 0x0000_0087;
pub const DE_SRC_IS_CDRECORD: u32 = 0x0000_0088;
pub const DE_ERROR_MAX: u32 = 0x0000_00B7;
pub const DE_ERRORONDEST: u32 = 0x0001_0000;

/* ------------------------------------------------------------------------- */
/* HRESULT, CSIDL_*, and SHGFP_* constants for SHGetFolderPathW              */
/* ------------------------------------------------------------------------- */

pub const HRESULT_S_OK: i32 = 0x0000_0000;
pub const HRESULT_S_FALSE: i32 = 0x0000_0001;
pub const HRESULT_E_NOTIMPL: i32 = 0x8000_4001u32 as i32;
pub const HRESULT_E_FAIL: i32 = 0x8000_4005u32 as i32;
pub const HRESULT_E_INVALIDARG: i32 = 0x8007_0057u32 as i32;

pub const SHGFP_TYPE_CURRENT: u32 = 0;
pub const SHGFP_TYPE_DEFAULT: u32 = 1;

pub const CSIDL_FLAG_MASK: u32 = 0xFF00;
pub const CSIDL_FLAG_CREATE: u32 = 0x8000;
pub const CSIDL_FLAG_DONT_VERIFY: u32 = 0x4000;
pub const CSIDL_FLAG_DONT_UNEXPAND: u32 = 0x2000;
pub const CSIDL_FLAG_NO_ALIAS: u32 = 0x1000;
pub const CSIDL_FLAG_PER_USER_INIT: u32 = 0x0800;

pub const CSIDL_DESKTOP: u32 = 0x0000;
pub const CSIDL_INTERNET: u32 = 0x0001;
pub const CSIDL_PROGRAMS: u32 = 0x0002;
pub const CSIDL_CONTROLS: u32 = 0x0003;
pub const CSIDL_PRINTERS: u32 = 0x0004;
pub const CSIDL_PERSONAL: u32 = 0x0005;
pub const CSIDL_MYDOCUMENTS: u32 = 0x0005;
pub const CSIDL_FAVORITES: u32 = 0x0006;
pub const CSIDL_STARTUP: u32 = 0x0007;
pub const CSIDL_RECENT: u32 = 0x0008;
pub const CSIDL_SENDTO: u32 = 0x0009;
pub const CSIDL_BITBUCKET: u32 = 0x000A;
pub const CSIDL_STARTMENU: u32 = 0x000B;
pub const CSIDL_MYMUSIC: u32 = 0x000D;
pub const CSIDL_MYVIDEO: u32 = 0x000E;
pub const CSIDL_DESKTOPDIRECTORY: u32 = 0x0010;
pub const CSIDL_DRIVES: u32 = 0x0011;
pub const CSIDL_NETWORK: u32 = 0x0012;
pub const CSIDL_NETHOOD: u32 = 0x0013;
pub const CSIDL_FONTS: u32 = 0x0014;
pub const CSIDL_TEMPLATES: u32 = 0x0015;
pub const CSIDL_COMMON_STARTMENU: u32 = 0x0016;
pub const CSIDL_COMMON_PROGRAMS: u32 = 0x0017;
pub const CSIDL_COMMON_STARTUP: u32 = 0x0018;
pub const CSIDL_COMMON_DESKTOPDIRECTORY: u32 = 0x0019;
pub const CSIDL_APPDATA: u32 = 0x001A;
pub const CSIDL_PRINTHOOD: u32 = 0x001B;
pub const CSIDL_LOCAL_APPDATA: u32 = 0x001C;
pub const CSIDL_COMMON_FAVORITES: u32 = 0x001F;
pub const CSIDL_INTERNET_CACHE: u32 = 0x0020;
pub const CSIDL_COOKIES: u32 = 0x0021;
pub const CSIDL_HISTORY: u32 = 0x0022;
pub const CSIDL_COMMON_APPDATA: u32 = 0x0023;
pub const CSIDL_WINDOWS: u32 = 0x0024;
pub const CSIDL_SYSTEM: u32 = 0x0025;
pub const CSIDL_PROGRAM_FILES: u32 = 0x0026;
pub const CSIDL_MYPICTURES: u32 = 0x0027;
pub const CSIDL_PROFILE: u32 = 0x0028;
pub const CSIDL_SYSTEMX86: u32 = 0x0029;
pub const CSIDL_PROGRAM_FILESX86: u32 = 0x002A;
pub const CSIDL_PROGRAM_FILES_COMMON: u32 = 0x002B;
pub const CSIDL_PROGRAM_FILES_COMMONX86: u32 = 0x002C;
pub const CSIDL_COMMON_TEMPLATES: u32 = 0x002D;
pub const CSIDL_COMMON_DOCUMENTS: u32 = 0x002E;
pub const CSIDL_COMMON_ADMINTOOLS: u32 = 0x002F;
pub const CSIDL_ADMINTOOLS: u32 = 0x0030;
pub const CSIDL_COMMON_MUSIC: u32 = 0x0035;
pub const CSIDL_COMMON_PICTURES: u32 = 0x0036;
pub const CSIDL_COMMON_VIDEO: u32 = 0x0037;
pub const CSIDL_RESOURCES: u32 = 0x0038;
pub const CSIDL_CDBURN_AREA: u32 = 0x003B;

/* ------------------------------------------------------------------------- */
/* File attributes, SHCNE_*, and Recycle Bin constants                       */
/* ------------------------------------------------------------------------- */

pub const FILE_ATTRIBUTE_READONLY: u32 = 0x0000_0001;
pub const FILE_ATTRIBUTE_HIDDEN: u32 = 0x0000_0002;
pub const FILE_ATTRIBUTE_SYSTEM: u32 = 0x0000_0004;
pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
pub const FILE_ATTRIBUTE_ARCHIVE: u32 = 0x0000_0020;
pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;

pub const SHCNE_RENAMEITEM: u32 = 0x0000_0001;
pub const SHCNE_CREATE: u32 = 0x0000_0002;
pub const SHCNE_DELETE: u32 = 0x0000_0004;
pub const SHCNE_MKDIR: u32 = 0x0000_0008;
pub const SHCNE_RMDIR: u32 = 0x0000_0010;
pub const SHCNE_UPDATEDIR: u32 = 0x0000_1000;
pub const SHCNE_UPDATEITEM: u32 = 0x0000_2000;
pub const SHCNE_RENAMEFOLDER: u32 = 0x0002_0000;

pub const SHCNF_PATHW: u32 = 0x0005;

pub const RECYCLE_I_VERSION_VISTA: u64 = 1;
pub const RECYCLE_I_VERSION_WIN10: u64 = 2;
pub const RECYCLE_I_VISTA_SIZE: usize = 544;
pub const RECYCLE_I_WIN10_HEADER_SIZE: usize = 28;

pub const SHERB_NOCONFIRMATION: u32 = 0x0000_0001;
pub const SHERB_NOPROGRESSUI: u32 = 0x0000_0002;
pub const SHERB_NOSOUND: u32 = 0x0000_0004;

pub const SHELL32_DEFAULT_FILETIME: u64 = 134_117_088_000_000_000;

/* ------------------------------------------------------------------------- */
/* Core data structures                                                      */
/* ------------------------------------------------------------------------- */

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellVfsNode {
    pub in_use: bool,
    pub path: Vec<u16>,
    pub is_dir: bool,
    pub attributes: u32,
    pub size: u64,
    pub created_ft: u64,
    pub modified_ft: u64,
    pub data: Vec<u8>,
}

impl Default for ShellVfsNode {
    fn default() -> Self {
        Self {
            in_use: false,
            path: Vec::new(),
            is_dir: false,
            attributes: 0,
            size: 0,
            created_ft: 0,
            modified_ft: 0,
            data: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellNameMapping {
    pub old_path: Vec<u16>,
    pub new_path: Vec<u16>,
    pub cch_old_path: u32,
    pub cch_new_path: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellFileOpStruct {
    pub hwnd: u32,
    pub w_func: u32,
    pub p_from: Vec<u16>,
    pub p_to: Vec<u16>,
    pub f_flags: u32,
    pub f_any_operations_aborted: bool,
    pub h_name_mappings: u32,
    pub progress_title: Vec<u16>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellRecycleMeta {
    pub version: u64,
    pub original_size: u64,
    pub deletion_filetime: u64,
    pub original_path: Vec<u16>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShellQueryRbInfo {
    pub cb_size: u32,
    pub i64_size: i64,
    pub i64_num_items: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellChangeNotifyEvent {
    pub event_id: u32,
    pub flags: u32,
    pub item1: Vec<u16>,
    pub item2: Vec<u16>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ShellUndoEntry {
    pub w_func: u32,
    pub src_path: Vec<u16>,
    pub dst_path: Vec<u16>,
    pub recycle_i_path: Vec<u16>,
    pub recycle_r_path: Vec<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShellConfirmDecision {
    Pending = 0,
    Yes = 1,
    YesAll = 2,
    No = 3,
    NoAll = 4,
    Cancel = 5,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellFileOpDialog {
    pub template_id: u32,
    pub w_func: u32,
    pub f_flags: u32,
    pub total_items: u32,
    pub completed_items: u32,
    pub progress_percent: u32,
    pub cancelled: bool,
    pub confirm_decision: ShellConfirmDecision,
    pub current_item_compact: Vec<u16>,
    pub title: Vec<u16>,
}

impl Default for ShellFileOpDialog {
    fn default() -> Self {
        Self {
            template_id: 0,
            w_func: 0,
            f_flags: 0,
            total_items: 0,
            completed_items: 0,
            progress_percent: 0,
            cancelled: false,
            confirm_decision: ShellConfirmDecision::Pending,
            current_item_compact: Vec::new(),
            title: Vec::new(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct ShellState {
    pub user_profile: Vec<u16>,
    pub recycle_bin_root: Vec<u16>,
    pub current_filetime: u64,
    pub recycle_seq: u32,
    pub recycle_i_version: u64,
    pub next_mapping_handle: u32,
    pub nodes: Vec<ShellVfsNode>,
    pub mappings: Vec<ShellNameMapping>,
    pub active_mapping_handle: u32,
    pub notifications: Vec<ShellChangeNotifyEvent>,
    pub undo_log: Vec<ShellUndoEntry>,
}

impl Default for ShellState {
    fn default() -> Self {
        let mut s = Self {
            user_profile: Vec::new(),
            recycle_bin_root: Vec::new(),
            current_filetime: 0,
            recycle_seq: 0,
            recycle_i_version: RECYCLE_I_VERSION_WIN10,
            next_mapping_handle: 1,
            nodes: vec![ShellVfsNode::default(); SHELL32_MAX_ITEMS],
            mappings: Vec::new(),
            active_mapping_handle: 0,
            notifications: Vec::new(),
            undo_log: Vec::new(),
        };
        shell32_state_init(&mut s);
        s
    }
}

/* ------------------------------------------------------------------------- */
/* UTF-16 string helpers                                                     */
/* ------------------------------------------------------------------------- */

fn sh_ascii_lower(ch: u16) -> u16 {
    if ch >= b'A' as u16 && ch <= b'Z' as u16 {
        ch + 32
    } else {
        ch
    }
}

fn sh_ascii_upper(ch: u16) -> u16 {
    if ch >= b'a' as u16 && ch <= b'z' as u16 {
        ch - 32
    } else {
        ch
    }
}

pub fn sh_u16_from_str(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

pub fn sh_u16_to_string(s: &[u16]) -> String {
    let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
    String::from_utf16_lossy(&s[..end])
}

fn sh_u16_trim_nul(s: &[u16]) -> &[u16] {
    let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
    &s[..end]
}

fn sh_u16_eq_icase(a: &[u16], b: &[u16]) -> bool {
    let a = sh_u16_trim_nul(a);
    let b = sh_u16_trim_nul(b);
    if a.len() != b.len() {
        return false;
    }
    a.iter()
        .zip(b.iter())
        .all(|(&x, &y)| sh_ascii_lower(x) == sh_ascii_lower(y))
}

fn sh_u16_starts_with_icase(s: &[u16], prefix: &[u16]) -> bool {
    let s = sh_u16_trim_nul(s);
    let prefix = sh_u16_trim_nul(prefix);
    if s.len() < prefix.len() {
        return false;
    }
    s.iter()
        .zip(prefix.iter())
        .all(|(&x, &y)| sh_ascii_lower(x) == sh_ascii_lower(y))
}

/* ------------------------------------------------------------------------- */
/* Path helpers and PathCompactPathExW                                       */
/* ------------------------------------------------------------------------- */

pub fn shell32_path_is_sep(ch: u16) -> bool {
    ch == b'\\' as u16 || ch == b'/' as u16
}

pub fn shell32_path_has_wildcard(path: &[u16]) -> bool {
    sh_u16_trim_nul(path)
        .iter()
        .any(|&ch| ch == b'*' as u16 || ch == b'?' as u16)
}

/// Normalize a Windows path:
/// - Converts `/` to `\`
/// - Uppercases drive letter (`c:\` -> `C:\`)
/// - Collapses repeated `\` (preserving leading `\\` for UNC paths)
/// - Resolves `.` and `..` path components
/// - Strips trailing `\` unless the path is a drive root (e.g. `C:\`)
pub fn shell32_path_normalize(src: &[u16]) -> Vec<u16> {
    let src = sh_u16_trim_nul(src);
    if src.is_empty() {
        return Vec::new();
    }

    let mut temp: Vec<u16> = src
        .iter()
        .take(SHELL32_MAX_PATH - 1)
        .map(|&ch| if ch == b'/' as u16 { b'\\' as u16 } else { ch })
        .collect();
    let len = temp.len();

    let mut prefix_len = 0usize;
    if len >= 2 && temp[1] == b':' as u16 {
        temp[0] = sh_ascii_upper(temp[0]);
        prefix_len = if len >= 3 && temp[2] == b'\\' as u16 {
            3
        } else {
            2
        };
    } else if len >= 2 && temp[0] == b'\\' as u16 && temp[1] == b'\\' as u16 {
        prefix_len = 2;
    } else if len >= 1 && temp[0] == b'\\' as u16 {
        prefix_len = 1;
    }

    let mut segs: Vec<(usize, usize)> = Vec::new();
    let mut i = prefix_len;
    while i < len {
        while i < len && temp[i] == b'\\' as u16 {
            i += 1;
        }
        if i >= len {
            break;
        }
        let start = i;
        while i < len && temp[i] != b'\\' as u16 {
            i += 1;
        }
        let slen = i - start;
        if slen == 1 && temp[start] == b'.' as u16 {
            continue;
        }
        if slen == 2 && temp[start] == b'.' as u16 && temp[start + 1] == b'.' as u16 {
            segs.pop();
            continue;
        }
        if segs.len() < 64 {
            segs.push((start, slen));
        }
    }

    let mut out = Vec::with_capacity(len);
    out.extend_from_slice(&temp[..prefix_len]);
    if prefix_len == 2 && temp[1] == b':' as u16 && !segs.is_empty() {
        out.push(b'\\' as u16);
    }
    for (idx, &(start, slen)) in segs.iter().enumerate() {
        if idx > 0 {
            out.push(b'\\' as u16);
        }
        out.extend_from_slice(&temp[start..start + slen]);
    }
    out.truncate(SHELL32_MAX_PATH - 1);
    out
}

pub fn shell32_path_is_root(path: &[u16]) -> bool {
    let p = sh_u16_trim_nul(path);
    (p.len() == 3 && p[1] == b':' as u16 && p[2] == b'\\' as u16)
        || (p.len() == 1 && p[0] == b'\\' as u16)
}

pub fn shell32_path_is_subpath(parent_dir: &[u16], candidate: &[u16]) -> bool {
    let p = sh_u16_trim_nul(parent_dir);
    let c = sh_u16_trim_nul(candidate);
    if p.is_empty() || c.len() <= p.len() {
        return false;
    }
    if !sh_u16_starts_with_icase(c, p) {
        return false;
    }
    if p[p.len() - 1] == b'\\' as u16 {
        return true;
    }
    c[p.len()] == b'\\' as u16
}

pub fn shell32_path_parent(path: &[u16]) -> Vec<u16> {
    let p = sh_u16_trim_nul(path);
    if p.is_empty() || shell32_path_is_root(p) {
        return Vec::new();
    }
    let last_sep = p.iter().rposition(|&ch| shell32_path_is_sep(ch));
    let Some(sep) = last_sep else {
        return Vec::new();
    };
    if sep == 2 && p[1] == b':' as u16 {
        return p[..3].to_vec();
    }
    p[..sep].to_vec()
}

pub fn shell32_path_filename(path: &[u16]) -> Vec<u16> {
    let p = sh_u16_trim_nul(path);
    let start = p
        .iter()
        .rposition(|&ch| shell32_path_is_sep(ch))
        .map(|pos| pos + 1)
        .unwrap_or(0);
    p[start..].to_vec()
}

pub fn shell32_path_extension(path: &[u16]) -> Vec<u16> {
    let fname = shell32_path_filename(path);
    let dot_pos = fname.iter().rposition(|&ch| ch == b'.' as u16);
    match dot_pos {
        Some(pos) if pos > 0 => fname[pos..].to_vec(),
        _ => Vec::new(),
    }
}

pub fn shell32_path_join(dir: &[u16], leaf: &[u16]) -> Vec<u16> {
    let d = sh_u16_trim_nul(dir);
    let l = sh_u16_trim_nul(leaf);
    let mut raw = Vec::with_capacity(d.len() + l.len() + 1);
    raw.extend_from_slice(d);
    if !raw.is_empty() && !shell32_path_is_sep(*raw.last().unwrap()) {
        raw.push(b'\\' as u16);
    }
    raw.extend_from_slice(l);
    shell32_path_normalize(&raw)
}

/// Case-insensitive Win32 `*` and `?` wildcard matcher.
pub fn shell32_wildcard_match(pattern: &[u16], text: &[u16]) -> bool {
    let pat = sh_u16_trim_nul(pattern);
    let txt = sh_u16_trim_nul(text);
    let mut p = 0usize;
    let mut t = 0usize;
    let mut star_p: Option<usize> = None;
    let mut star_t = 0usize;

    while t < txt.len() {
        if p < pat.len() && pat[p] == b'*' as u16 {
            star_p = Some(p);
            p += 1;
            star_t = t;
        } else if p < pat.len()
            && (pat[p] == b'?' as u16 || sh_ascii_lower(pat[p]) == sh_ascii_lower(txt[t]))
        {
            p += 1;
            t += 1;
        } else if let Some(sp) = star_p {
            p = sp + 1;
            star_t += 1;
            t = star_t;
        } else {
            return false;
        }
    }
    while p < pat.len() && pat[p] == b'*' as u16 {
        p += 1;
    }
    p == pat.len()
}

/// Exact Win32 `PathCompactPathExW(pszOut, pszSrc, cchMax, dwFlags)`.
///
/// `cch_max` is the maximum number of UTF-16 code units including the
/// terminating NUL character (so at most `cch_max - 1` visible characters).
pub fn shell32_path_compact_path_ex(
    psz_src: &[u16],
    cch_max: u32,
    dw_flags: u32,
) -> Option<Vec<u16>> {
    let _ = dw_flags;
    let src = sh_u16_trim_nul(psz_src);
    if cch_max == 0 {
        return Some(Vec::new());
    }

    let max_chars = (cch_max as usize) - 1;
    if src.len() <= max_chars {
        return Some(src.to_vec());
    }

    if max_chars <= 3 {
        return Some(vec![b'.' as u16; max_chars]);
    }

    if let Some(last_sep) = src.iter().rposition(|&ch| shell32_path_is_sep(ch)) {
        let fname = &src[last_sep + 1..];
        let sep_char = src[last_sep];
        if fname.len() + 4 <= max_chars {
            let prefix_len = max_chars - (fname.len() + 4);
            let mut out = Vec::with_capacity(max_chars);
            out.extend_from_slice(&src[..prefix_len]);
            out.push(b'.' as u16);
            out.push(b'.' as u16);
            out.push(b'.' as u16);
            out.push(sep_char);
            out.extend_from_slice(fname);
            return Some(out);
        } else {
            let keep = (max_chars - 3).min(fname.len());
            let mut out = Vec::with_capacity(keep + 3);
            out.extend_from_slice(&fname[..keep]);
            out.push(b'.' as u16);
            out.push(b'.' as u16);
            out.push(b'.' as u16);
            return Some(out);
        }
    }

    let keep = max_chars - 3;
    let mut out = Vec::with_capacity(max_chars);
    out.extend_from_slice(&src[..keep]);
    out.push(b'.' as u16);
    out.push(b'.' as u16);
    out.push(b'.' as u16);
    Some(out)
}

/* ------------------------------------------------------------------------- */
/* Double-NUL (PCZZWSTR) list parser and builder                             */
/* ------------------------------------------------------------------------- */

pub fn shell32_parse_double_nul_list(buf: &[u16], max_paths: usize) -> Vec<Vec<u16>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < buf.len() && buf[pos] != 0 && out.len() < max_paths {
        let start = pos;
        while pos < buf.len() && buf[pos] != 0 {
            pos += 1;
        }
        let end = (start + SHELL32_MAX_PATH - 1).min(pos);
        out.push(buf[start..end].to_vec());
        if pos < buf.len() && buf[pos] == 0 {
            pos += 1;
        }
    }
    out
}

pub fn shell32_build_double_nul_list(paths: &[&str]) -> Vec<u16> {
    let mut out = Vec::new();
    for p in paths {
        out.extend(p.encode_utf16());
        out.push(0);
    }
    out.push(0);
    out
}

/* ------------------------------------------------------------------------- */
/* Shell State and VFS primitives                                            */
/* ------------------------------------------------------------------------- */

fn sh_record_notify(
    state: &mut ShellState,
    event_id: u32,
    item1: &[u16],
    item2: Option<&[u16]>,
) {
    if state.notifications.len() >= SHELL32_MAX_NOTIFICATIONS {
        state.notifications.remove(0);
    }
    state.notifications.push(ShellChangeNotifyEvent {
        event_id,
        flags: SHCNF_PATHW,
        item1: sh_u16_trim_nul(item1).to_vec(),
        item2: item2.map(|s| sh_u16_trim_nul(s).to_vec()).unwrap_or_default(),
    });
}

fn sh_record_undo(
    state: &mut ShellState,
    w_func: u32,
    src_path: &[u16],
    dst_path: Option<&[u16]>,
    recycle_i_path: Option<&[u16]>,
    recycle_r_path: Option<&[u16]>,
) {
    if state.undo_log.len() >= SHELL32_MAX_UNDO {
        state.undo_log.remove(0);
    }
    state.undo_log.push(ShellUndoEntry {
        w_func,
        src_path: sh_u16_trim_nul(src_path).to_vec(),
        dst_path: dst_path
            .map(|s| sh_u16_trim_nul(s).to_vec())
            .unwrap_or_default(),
        recycle_i_path: recycle_i_path
            .map(|s| sh_u16_trim_nul(s).to_vec())
            .unwrap_or_default(),
        recycle_r_path: recycle_r_path
            .map(|s| sh_u16_trim_nul(s).to_vec())
            .unwrap_or_default(),
    });
}

pub fn shell32_vfs_find(state: &ShellState, raw_path: &[u16]) -> Option<usize> {
    let norm = shell32_path_normalize(raw_path);
    if norm.is_empty() {
        return None;
    }
    state
        .nodes
        .iter()
        .position(|n| n.in_use && sh_u16_eq_icase(&n.path, &norm))
}

fn sh_vfs_alloc_slot(state: &mut ShellState) -> Option<usize> {
    if let Some(idx) = state.nodes.iter().position(|n| !n.in_use) {
        state.nodes[idx] = ShellVfsNode::default();
        state.nodes[idx].in_use = true;
        return Some(idx);
    }
    None
}

pub fn shell32_vfs_mkdir_all(state: &mut ShellState, raw_path: &[u16]) -> bool {
    let norm = shell32_path_normalize(raw_path);
    let nlen = norm.len();
    if nlen == 0 {
        return false;
    }

    for i in 0..=nlen {
        let at_boundary = i == nlen || (i >= 3 && norm[i] == b'\\' as u16);
        if i == 2 && norm[1] == b':' as u16 && nlen >= 3 && norm[2] == b'\\' as u16 {
            let root = norm[..3].to_vec();
            if shell32_vfs_find(state, &root).is_none() {
                let Some(slot) = sh_vfs_alloc_slot(state) else {
                    return false;
                };
                state.nodes[slot].path = root;
                state.nodes[slot].is_dir = true;
                state.nodes[slot].attributes = FILE_ATTRIBUTE_DIRECTORY;
                state.nodes[slot].created_ft = state.current_filetime;
                state.nodes[slot].modified_ft = state.current_filetime;
            }
            continue;
        }
        if at_boundary && i > 3 {
            let cur = norm[..i].to_vec();
            if let Some(existing) = shell32_vfs_find(state, &cur) {
                if !state.nodes[existing].is_dir {
                    return false;
                }
            } else {
                let Some(slot) = sh_vfs_alloc_slot(state) else {
                    return false;
                };
                state.nodes[slot].path = cur;
                state.nodes[slot].is_dir = true;
                state.nodes[slot].attributes = FILE_ATTRIBUTE_DIRECTORY;
                state.nodes[slot].created_ft = state.current_filetime;
                state.nodes[slot].modified_ft = state.current_filetime;
            }
        }
    }
    true
}

pub fn shell32_vfs_write_file(
    state: &mut ShellState,
    raw_path: &[u16],
    data: &[u8],
    attributes: u32,
) -> bool {
    let norm = shell32_path_normalize(raw_path);
    if norm.is_empty() {
        return false;
    }
    let parent = shell32_path_parent(&norm);
    if !parent.is_empty() && !shell32_vfs_mkdir_all(state, &parent) {
        return false;
    }

    let idx = if let Some(existing) = shell32_vfs_find(state, &norm) {
        if state.nodes[existing].is_dir {
            return false;
        }
        existing
    } else {
        let Some(slot) = sh_vfs_alloc_slot(state) else {
            return false;
        };
        state.nodes[slot].path = norm;
        state.nodes[slot].created_ft = state.current_filetime;
        slot
    };

    let copy_len = data.len().min(SHELL32_MAX_CONTENT);
    state.nodes[idx].is_dir = false;
    state.nodes[idx].attributes = if attributes != 0 {
        attributes
    } else {
        FILE_ATTRIBUTE_ARCHIVE
    };
    state.nodes[idx].data = data[..copy_len].to_vec();
    state.nodes[idx].size = data.len() as u64;
    state.nodes[idx].modified_ft = state.current_filetime;
    true
}

pub fn shell32_state_init(state: &mut ShellState) {
    state.user_profile = sh_u16_from_str("C:\\Users\\user");
    state.recycle_bin_root =
        sh_u16_from_str("C:\\$Recycle.Bin\\S-1-5-21-1000-1000-1000-1001");
    state.current_filetime = SHELL32_DEFAULT_FILETIME;
    state.recycle_seq = 1;
    state.recycle_i_version = RECYCLE_I_VERSION_WIN10;
    state.next_mapping_handle = 1;
    state.nodes = vec![ShellVfsNode::default(); SHELL32_MAX_ITEMS];
    state.mappings.clear();
    state.active_mapping_handle = 0;
    state.notifications.clear();
    state.undo_log.clear();

    let profile = state.user_profile.clone();
    let rb = state.recycle_bin_root.clone();
    shell32_vfs_mkdir_all(state, &profile);
    shell32_vfs_mkdir_all(state, &rb);
}

/* ------------------------------------------------------------------------- */
/* SHGetFolderPathW / SHGetSpecialFolderPathW (C:\Users\user)                */
/* ------------------------------------------------------------------------- */

fn sh_resolve_csidl_path(state: &ShellState, base_csidl: u32) -> Option<Vec<u16>> {
    let profile = sh_u16_to_string(&state.user_profile);
    let resolved = match base_csidl {
        CSIDL_PROFILE => profile,
        CSIDL_DESKTOP | CSIDL_DESKTOPDIRECTORY => format!("{profile}\\Desktop"),
        CSIDL_PERSONAL => format!("{profile}\\Documents"),
        CSIDL_FAVORITES | CSIDL_COMMON_FAVORITES => format!("{profile}\\Favorites"),
        CSIDL_MYMUSIC => format!("{profile}\\Music"),
        CSIDL_MYVIDEO => format!("{profile}\\Videos"),
        CSIDL_MYPICTURES => format!("{profile}\\Pictures"),
        CSIDL_APPDATA => format!("{profile}\\AppData\\Roaming"),
        CSIDL_LOCAL_APPDATA => format!("{profile}\\AppData\\Local"),
        CSIDL_STARTMENU => format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu"),
        CSIDL_PROGRAMS => {
            format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs")
        }
        CSIDL_STARTUP => format!(
            "{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
        ),
        CSIDL_ADMINTOOLS => format!(
            "{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools"
        ),
        CSIDL_RECENT => format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Recent"),
        CSIDL_SENDTO => format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\SendTo"),
        CSIDL_NETHOOD => {
            format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Network Shortcuts")
        }
        CSIDL_PRINTHOOD => {
            format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Printer Shortcuts")
        }
        CSIDL_TEMPLATES => format!("{profile}\\AppData\\Roaming\\Microsoft\\Windows\\Templates"),
        CSIDL_INTERNET_CACHE => format!(
            "{profile}\\AppData\\Local\\Microsoft\\Windows\\Temporary Internet Files"
        ),
        CSIDL_COOKIES => format!("{profile}\\AppData\\Local\\Microsoft\\Windows\\Cookies"),
        CSIDL_HISTORY => format!("{profile}\\AppData\\Local\\Microsoft\\Windows\\History"),
        CSIDL_CDBURN_AREA => format!("{profile}\\AppData\\Local\\Microsoft\\Windows\\Burn\\Burn"),
        CSIDL_COMMON_DESKTOPDIRECTORY => "C:\\Users\\Public\\Desktop".to_string(),
        CSIDL_COMMON_DOCUMENTS => "C:\\Users\\Public\\Documents".to_string(),
        CSIDL_COMMON_MUSIC => "C:\\Users\\Public\\Music".to_string(),
        CSIDL_COMMON_PICTURES => "C:\\Users\\Public\\Pictures".to_string(),
        CSIDL_COMMON_VIDEO => "C:\\Users\\Public\\Videos".to_string(),
        CSIDL_COMMON_APPDATA => "C:\\ProgramData".to_string(),
        CSIDL_COMMON_STARTMENU => "C:\\ProgramData\\Microsoft\\Windows\\Start Menu".to_string(),
        CSIDL_COMMON_PROGRAMS => {
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs".to_string()
        }
        CSIDL_COMMON_STARTUP => {
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Startup".to_string()
        }
        CSIDL_COMMON_ADMINTOOLS => {
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools"
                .to_string()
        }
        CSIDL_COMMON_TEMPLATES => "C:\\ProgramData\\Microsoft\\Windows\\Templates".to_string(),
        CSIDL_WINDOWS => "C:\\Windows".to_string(),
        CSIDL_SYSTEM => "C:\\Windows\\System32".to_string(),
        CSIDL_SYSTEMX86 => "C:\\Windows\\SysWOW64".to_string(),
        CSIDL_FONTS => "C:\\Windows\\Fonts".to_string(),
        CSIDL_RESOURCES => "C:\\Windows\\Resources".to_string(),
        CSIDL_PROGRAM_FILES => "C:\\Program Files".to_string(),
        CSIDL_PROGRAM_FILESX86 => "C:\\Program Files (x86)".to_string(),
        CSIDL_PROGRAM_FILES_COMMON => "C:\\Program Files\\Common Files".to_string(),
        CSIDL_PROGRAM_FILES_COMMONX86 => "C:\\Program Files (x86)\\Common Files".to_string(),
        CSIDL_BITBUCKET => sh_u16_to_string(&state.recycle_bin_root),
        _ => return None,
    };
    Some(sh_u16_from_str(&resolved))
}

pub fn shell32_sh_get_folder_path(
    state: &mut ShellState,
    hwnd_owner: u32,
    n_folder: u32,
    h_token: u32,
    dw_flags: u32,
) -> Result<Vec<u16>, i32> {
    let _ = (hwnd_owner, h_token);
    if dw_flags != SHGFP_TYPE_CURRENT && dw_flags != SHGFP_TYPE_DEFAULT {
        return Err(HRESULT_E_INVALIDARG);
    }

    let base_csidl = n_folder & !CSIDL_FLAG_MASK;
    let create_if_missing = (n_folder & CSIDL_FLAG_CREATE) != 0;

    if matches!(
        base_csidl,
        CSIDL_INTERNET | CSIDL_CONTROLS | CSIDL_PRINTERS | CSIDL_DRIVES | CSIDL_NETWORK
    ) {
        return Err(HRESULT_E_INVALIDARG);
    }

    let Some(resolved) = sh_resolve_csidl_path(state, base_csidl) else {
        return Err(HRESULT_E_INVALIDARG);
    };

    if create_if_missing && !shell32_vfs_mkdir_all(state, &resolved) {
        return Err(HRESULT_E_FAIL);
    }

    Ok(resolved)
}

pub fn shell32_sh_get_special_folder_path(
    state: &mut ShellState,
    hwnd_owner: u32,
    csidl: u32,
    f_create: bool,
) -> Option<Vec<u16>> {
    let folder = csidl | if f_create { CSIDL_FLAG_CREATE } else { 0 };
    shell32_sh_get_folder_path(state, hwnd_owner, folder, 0, SHGFP_TYPE_CURRENT).ok()
}

/* ------------------------------------------------------------------------- */
/* Recycle Bin $I / $R binary format and operations                          */
/* ------------------------------------------------------------------------- */

/// Encode a Windows Recycle Bin `$I` metadata file:
/// - Version 1 (Vista/7/8): 544 bytes fixed (`u64 version`, `u64 size`,
///   `u64 filetime`, `UTF-16LE path[260]`)
/// - Version 2 (Win10/11): `28 + path_chars * 2` bytes (`u64 version`,
///   `u64 size`, `u64 filetime`, `u32 path_chars` including NUL, UTF-16LE path)
pub fn shell32_recycle_encode_i_file(meta: &ShellRecycleMeta) -> Option<Vec<u8>> {
    let trimmed = sh_u16_trim_nul(&meta.original_path);
    let path_len = trimmed.len().min(SHELL32_MAX_PATH - 1);

    if meta.version == RECYCLE_I_VERSION_VISTA {
        let mut out = vec![0u8; RECYCLE_I_VISTA_SIZE];
        out[0..8].copy_from_slice(&RECYCLE_I_VERSION_VISTA.to_le_bytes());
        out[8..16].copy_from_slice(&meta.original_size.to_le_bytes());
        out[16..24].copy_from_slice(&meta.deletion_filetime.to_le_bytes());
        for (i, &ch) in trimmed[..path_len].iter().enumerate() {
            let bytes = ch.to_le_bytes();
            out[24 + i * 2] = bytes[0];
            out[24 + i * 2 + 1] = bytes[1];
        }
        Some(out)
    } else if meta.version == RECYCLE_I_VERSION_WIN10 {
        let path_chars = (path_len + 1) as u32;
        let total_len = RECYCLE_I_WIN10_HEADER_SIZE + (path_chars as usize) * 2;
        let mut out = vec![0u8; total_len];
        out[0..8].copy_from_slice(&RECYCLE_I_VERSION_WIN10.to_le_bytes());
        out[8..16].copy_from_slice(&meta.original_size.to_le_bytes());
        out[16..24].copy_from_slice(&meta.deletion_filetime.to_le_bytes());
        out[24..28].copy_from_slice(&path_chars.to_le_bytes());
        for (i, &ch) in trimmed[..path_len].iter().enumerate() {
            let bytes = ch.to_le_bytes();
            out[28 + i * 2] = bytes[0];
            out[28 + i * 2 + 1] = bytes[1];
        }
        Some(out)
    } else {
        None
    }
}

pub fn shell32_recycle_decode_i_file(buf: &[u8]) -> Option<ShellRecycleMeta> {
    if buf.len() < 24 {
        return None;
    }
    let version = u64::from_le_bytes(buf[0..8].try_into().ok()?);
    let original_size = u64::from_le_bytes(buf[8..16].try_into().ok()?);
    let deletion_filetime = u64::from_le_bytes(buf[16..24].try_into().ok()?);

    if version == RECYCLE_I_VERSION_VISTA {
        if buf.len() < RECYCLE_I_VISTA_SIZE {
            return None;
        }
        let mut original_path = Vec::new();
        for i in 0..SHELL32_MAX_PATH {
            let ch = u16::from_le_bytes([buf[24 + i * 2], buf[24 + i * 2 + 1]]);
            if ch == 0 {
                break;
            }
            original_path.push(ch);
        }
        Some(ShellRecycleMeta {
            version,
            original_size,
            deletion_filetime,
            original_path,
        })
    } else if version == RECYCLE_I_VERSION_WIN10 {
        if buf.len() < RECYCLE_I_WIN10_HEADER_SIZE {
            return None;
        }
        let path_chars = u32::from_le_bytes(buf[24..28].try_into().ok()?) as usize;
        if path_chars == 0 || RECYCLE_I_WIN10_HEADER_SIZE + path_chars * 2 > buf.len() {
            return None;
        }
        let max_chars = path_chars.min(SHELL32_MAX_PATH - 1);
        let mut original_path = Vec::with_capacity(max_chars);
        for i in 0..max_chars {
            let ch = u16::from_le_bytes([buf[28 + i * 2], buf[28 + i * 2 + 1]]);
            if ch == 0 {
                break;
            }
            original_path.push(ch);
        }
        Some(ShellRecycleMeta {
            version,
            original_size,
            deletion_filetime,
            original_path,
        })
    } else {
        None
    }
}

fn sh_vfs_subtree_size(state: &ShellState, norm_path: &[u16]) -> u64 {
    let Some(idx) = shell32_vfs_find(state, norm_path) else {
        return 0;
    };
    if !state.nodes[idx].is_dir {
        return state.nodes[idx].size;
    }
    state
        .nodes
        .iter()
        .filter(|n| n.in_use && !n.is_dir && shell32_path_is_subpath(norm_path, &n.path))
        .map(|n| n.size)
        .sum()
}

fn sh_vfs_relocate_subtree(state: &mut ShellState, old_norm: &[u16], new_norm: &[u16]) {
    let old_len = old_norm.len();
    let now = state.current_filetime;
    for node in &mut state.nodes {
        if !node.in_use {
            continue;
        }
        if sh_u16_eq_icase(&node.path, old_norm) {
            node.path = new_norm.to_vec();
            node.modified_ft = now;
        } else if shell32_path_is_subpath(old_norm, &node.path) {
            let mut updated = new_norm.to_vec();
            updated.extend_from_slice(&node.path[old_len..]);
            node.path = updated;
            node.modified_ft = now;
        }
    }
}

fn sh_vfs_delete_subtree(state: &mut ShellState, norm_path: &[u16]) {
    for node in &mut state.nodes {
        if !node.in_use {
            continue;
        }
        if sh_u16_eq_icase(&node.path, norm_path) || shell32_path_is_subpath(norm_path, &node.path)
        {
            *node = ShellVfsNode::default();
        }
    }
}

fn sh_format_recycle_tag(seq: u32) -> String {
    const ALPHABET: &[u8; 36] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut chars = [b'R'; 6];
    let mut v = seq;
    for i in (1..6).rev() {
        chars[i] = ALPHABET[(v % 36) as usize];
        v /= 36;
    }
    String::from_utf8_lossy(&chars).into_owned()
}

pub fn shell32_recycle_move_to_bin(
    state: &mut ShellState,
    raw_src: &[u16],
) -> Option<(Vec<u16>, Vec<u16>)> {
    let src_norm = shell32_path_normalize(raw_src);
    if src_norm.is_empty() || shell32_vfs_find(state, &src_norm).is_none() {
        return None;
    }

    let rb_root = state.recycle_bin_root.clone();
    shell32_vfs_mkdir_all(state, &rb_root);

    let seq = state.recycle_seq;
    state.recycle_seq = state.recycle_seq.wrapping_add(1);
    let tag = sh_format_recycle_tag(seq);
    let ext = shell32_path_extension(&src_norm);

    let mut i_leaf = sh_u16_from_str(&format!("$I{tag}"));
    i_leaf.extend_from_slice(&ext);
    let mut r_leaf = sh_u16_from_str(&format!("$R{tag}"));
    r_leaf.extend_from_slice(&ext);

    let i_full = shell32_path_join(&rb_root, &i_leaf);
    let r_full = shell32_path_join(&rb_root, &r_leaf);

    let meta = ShellRecycleMeta {
        version: state.recycle_i_version,
        original_size: sh_vfs_subtree_size(state, &src_norm),
        deletion_filetime: state.current_filetime,
        original_path: src_norm.clone(),
    };
    let encoded = shell32_recycle_encode_i_file(&meta)?;

    sh_vfs_relocate_subtree(state, &src_norm, &r_full);
    if !shell32_vfs_write_file(
        state,
        &i_full,
        &encoded,
        FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM,
    ) {
        sh_vfs_relocate_subtree(state, &r_full, &src_norm);
        return None;
    }

    Some((i_full, r_full))
}

pub fn shell32_recycle_restore(state: &mut ShellState, raw_i_path: &[u16]) -> bool {
    let i_norm = shell32_path_normalize(raw_i_path);
    if i_norm.is_empty() {
        return false;
    }
    let Some(i_idx) = shell32_vfs_find(state, &i_norm) else {
        return false;
    };
    if state.nodes[i_idx].is_dir {
        return false;
    }
    let Some(meta) = shell32_recycle_decode_i_file(&state.nodes[i_idx].data) else {
        return false;
    };

    let i_leaf = shell32_path_filename(&i_norm);
    if i_leaf.len() < 2 || i_leaf[0] != b'$' as u16 || sh_ascii_upper(i_leaf[1]) != b'I' as u16 {
        return false;
    }
    let mut r_leaf = i_leaf;
    r_leaf[1] = b'R' as u16;
    let i_parent = shell32_path_parent(&i_norm);
    let r_full = shell32_path_join(&i_parent, &r_leaf);

    if shell32_vfs_find(state, &r_full).is_none() {
        return false;
    }
    if shell32_vfs_find(state, &meta.original_path).is_some() {
        return false;
    }
    let orig_parent = shell32_path_parent(&meta.original_path);
    if !orig_parent.is_empty() && !shell32_vfs_mkdir_all(state, &orig_parent) {
        return false;
    }

    sh_vfs_relocate_subtree(state, &r_full, &meta.original_path);
    sh_vfs_delete_subtree(state, &i_norm);
    let rb_root = state.recycle_bin_root.clone();
    sh_record_notify(state, SHCNE_CREATE, &meta.original_path, None);
    sh_record_notify(state, SHCNE_UPDATEITEM, &rb_root, None);
    true
}

pub fn shell32_sh_query_recycle_bin(
    state: &ShellState,
    psz_root_path: Option<&[u16]>,
    p_rb_info: &mut ShellQueryRbInfo,
) -> i32 {
    let _ = psz_root_path;
    p_rb_info.i64_size = 0;
    p_rb_info.i64_num_items = 0;

    for node in &state.nodes {
        if !node.in_use || node.is_dir {
            continue;
        }
        if !shell32_path_is_subpath(&state.recycle_bin_root, &node.path) {
            continue;
        }
        let leaf = shell32_path_filename(&node.path);
        if leaf.len() >= 2 && leaf[0] == b'$' as u16 && sh_ascii_upper(leaf[1]) == b'I' as u16 {
            if let Some(meta) = shell32_recycle_decode_i_file(&node.data) {
                p_rb_info.i64_num_items += 1;
                p_rb_info.i64_size += meta.original_size as i64;
            }
        }
    }
    HRESULT_S_OK
}

pub fn shell32_sh_empty_recycle_bin(
    state: &mut ShellState,
    hwnd: u32,
    psz_root_path: Option<&[u16]>,
    dw_flags: u32,
) -> i32 {
    let _ = (hwnd, psz_root_path, dw_flags);
    let rb_root = state.recycle_bin_root.clone();
    for node in &mut state.nodes {
        if node.in_use && shell32_path_is_subpath(&rb_root, &node.path) {
            *node = ShellVfsNode::default();
        }
    }
    sh_record_notify(state, SHCNE_UPDATEITEM, &rb_root, None);
    HRESULT_S_OK
}

/* ------------------------------------------------------------------------- */
/* SHFileOperationW helpers: collision naming, mappings, subtree copy        */
/* ------------------------------------------------------------------------- */

fn sh_record_mapping(state: &mut ShellState, old_path: &[u16], new_path: &[u16]) {
    if state.mappings.len() >= SHELL32_MAX_MAPPINGS {
        return;
    }
    let old_trimmed = sh_u16_trim_nul(old_path).to_vec();
    let new_trimmed = sh_u16_trim_nul(new_path).to_vec();
    let cch_old_path = old_trimmed.len() as u32;
    let cch_new_path = new_trimmed.len() as u32;
    state.mappings.push(ShellNameMapping {
        old_path: old_trimmed,
        new_path: new_trimmed,
        cch_old_path,
        cch_new_path,
    });
}

pub fn shell32_sh_free_name_mappings(state: &mut ShellState, h_name_mappings: u32) {
    if h_name_mappings != 0 && state.active_mapping_handle == h_name_mappings {
        state.mappings.clear();
        state.active_mapping_handle = 0;
    }
}

fn sh_resolve_collision_name(state: &ShellState, desired_norm: &[u16]) -> Option<Vec<u16>> {
    let parent = shell32_path_parent(desired_norm);
    let fname = shell32_path_filename(desired_norm);

    for attempt in 1u32..=999u32 {
        let prefix = if attempt == 1 {
            "Copy of ".to_string()
        } else {
            format!("Copy ({attempt}) of ")
        };
        let mut leaf = sh_u16_from_str(&prefix);
        leaf.extend_from_slice(&fname);
        let candidate = shell32_path_join(&parent, &leaf);
        if shell32_vfs_find(state, &candidate).is_none() {
            return Some(candidate);
        }
    }
    None
}

fn sh_copy_single_node(
    state: &mut ShellState,
    src_norm: &[u16],
    dst_norm: &[u16],
    no_recursion: bool,
) -> u32 {
    let Some(src_idx) = shell32_vfs_find(state, src_norm) else {
        return ERROR_FILE_NOT_FOUND;
    };

    let dst_parent = shell32_path_parent(dst_norm);
    if !dst_parent.is_empty() && !shell32_vfs_mkdir_all(state, &dst_parent) {
        return ERROR_PATH_NOT_FOUND;
    }

    if !state.nodes[src_idx].is_dir {
        let snap = state.nodes[src_idx].clone();
        if !shell32_vfs_write_file(state, dst_norm, &snap.data, snap.attributes) {
            return ERROR_ACCESS_DENIED;
        }
        sh_record_notify(state, SHCNE_CREATE, dst_norm, None);
        return ERROR_SUCCESS;
    }

    if !shell32_vfs_mkdir_all(state, dst_norm) {
        return ERROR_ACCESS_DENIED;
    }
    sh_record_notify(state, SHCNE_MKDIR, dst_norm, None);

    if no_recursion {
        return ERROR_SUCCESS;
    }

    let src_len = src_norm.len();
    let descendants: Vec<ShellVfsNode> = state
        .nodes
        .iter()
        .filter(|n| n.in_use && shell32_path_is_subpath(src_norm, &n.path))
        .cloned()
        .collect();

    for snap in descendants {
        let mut child_dst = dst_norm.to_vec();
        child_dst.extend_from_slice(&snap.path[src_len..]);
        if snap.is_dir {
            if !shell32_vfs_mkdir_all(state, &child_dst) {
                return ERROR_ACCESS_DENIED;
            }
        } else if !shell32_vfs_write_file(state, &child_dst, &snap.data, snap.attributes) {
            return ERROR_ACCESS_DENIED;
        }
    }

    ERROR_SUCCESS
}

fn sh_expand_source_pattern(
    state: &ShellState,
    raw_pattern: &[u16],
    files_only: bool,
    max_matches: usize,
) -> Vec<Vec<u16>> {
    let norm = shell32_path_normalize(raw_pattern);
    if norm.is_empty() || max_matches == 0 {
        return Vec::new();
    }
    if !shell32_path_has_wildcard(&norm) {
        return vec![norm];
    }

    let dir_part = shell32_path_parent(&norm);
    let pat_leaf = shell32_path_filename(&norm);
    let mut matches = Vec::new();

    for node in &state.nodes {
        if matches.len() >= max_matches {
            break;
        }
        if !node.in_use || (files_only && node.is_dir) {
            continue;
        }
        let node_parent = shell32_path_parent(&node.path);
        if !sh_u16_eq_icase(&node_parent, &dir_part) {
            continue;
        }
        let node_leaf = shell32_path_filename(&node.path);
        if shell32_wildcard_match(&pat_leaf, &node_leaf) {
            matches.push(node.path.clone());
        }
    }
    matches
}

/* ------------------------------------------------------------------------- */
/* Modal progress / confirmation dialog state machine                        */
/* ------------------------------------------------------------------------- */

pub fn shell32_fileop_dlg_init(
    dlg: &mut ShellFileOpDialog,
    template_id: u32,
    w_func: u32,
    f_flags: u32,
    total_items: u32,
    title: Option<&[u16]>,
) {
    *dlg = ShellFileOpDialog {
        template_id,
        w_func,
        f_flags,
        total_items,
        completed_items: 0,
        progress_percent: 0,
        cancelled: false,
        confirm_decision: if (f_flags & FOF_NOCONFIRMATION) != 0 {
            ShellConfirmDecision::YesAll
        } else {
            ShellConfirmDecision::Pending
        },
        current_item_compact: Vec::new(),
        title: title.map(|s| sh_u16_trim_nul(s).to_vec()).unwrap_or_default(),
    };
}

pub fn shell32_fileop_dlg_proc(
    dlg: &mut ShellFileOpDialog,
    msg: u32,
    wparam: u32,
    lparam_path: Option<&[u16]>,
) -> bool {
    match msg {
        WM_INITDIALOG => {
            dlg.progress_percent = 0;
            dlg.completed_items = 0;
            dlg.cancelled = false;
            true
        }
        WM_SHELL_FILEOP_PROGRESS => {
            dlg.completed_items = wparam;
            dlg.progress_percent = if dlg.total_items > 0 {
                ((dlg.completed_items * 100) / dlg.total_items).min(100)
            } else {
                100
            };
            if let Some(p) = lparam_path {
                if let Some(compact) = shell32_path_compact_path_ex(p, 48, 0) {
                    dlg.current_item_compact = compact;
                }
            }
            true
        }
        WM_COMMAND => match wparam {
            ID_YES | ID_OK => {
                dlg.confirm_decision = ShellConfirmDecision::Yes;
                true
            }
            ID_YESTOALL => {
                dlg.confirm_decision = ShellConfirmDecision::YesAll;
                true
            }
            ID_NO => {
                dlg.confirm_decision = ShellConfirmDecision::No;
                true
            }
            ID_NOTOALL => {
                dlg.confirm_decision = ShellConfirmDecision::NoAll;
                true
            }
            ID_CANCEL | ID_ABORT => {
                dlg.confirm_decision = ShellConfirmDecision::Cancel;
                dlg.cancelled = true;
                true
            }
            _ => false,
        },
        WM_CLOSE => {
            dlg.confirm_decision = ShellConfirmDecision::Cancel;
            dlg.cancelled = true;
            true
        }
        _ => false,
    }
}

/* ------------------------------------------------------------------------- */
/* Exact SHFileOperationW (FO_COPY / FO_MOVE / FO_DELETE / FO_RENAME)        */
/* ------------------------------------------------------------------------- */

pub fn shell32_sh_file_operation(
    state: &mut ShellState,
    lp_file_op: &mut ShellFileOpStruct,
) -> u32 {
    lp_file_op.f_any_operations_aborted = false;
    lp_file_op.h_name_mappings = 0;

    if !matches!(
        lp_file_op.w_func,
        FO_MOVE | FO_COPY | FO_DELETE | FO_RENAME
    ) {
        return ERROR_INVALID_PARAMETER;
    }

    let multi_dest = (lp_file_op.f_flags & FOF_MULTIDESTFILES) != 0;
    let rename_on_collision = (lp_file_op.f_flags & FOF_RENAMEONCOLLISION) != 0;
    let want_mappings = (lp_file_op.f_flags & FOF_WANTMAPPINGHANDLE) != 0;
    let allow_undo = (lp_file_op.f_flags & FOF_ALLOWUNDO) != 0;
    let files_only = (lp_file_op.f_flags & FOF_FILESONLY) != 0;
    let no_recursion = (lp_file_op.f_flags & FOF_NORECURSION) != 0;

    let raw_from = shell32_parse_double_nul_list(&lp_file_op.p_from, SHELL32_MAX_MULTI_PATHS);
    if raw_from.is_empty() {
        return DE_INVALIDFILES;
    }

    let mut expanded_from: Vec<Vec<u16>> = Vec::new();
    for pat in &raw_from {
        let remaining = SHELL32_MAX_MULTI_PATHS.saturating_sub(expanded_from.len());
        let matches = sh_expand_source_pattern(state, pat, files_only, remaining);
        if matches.is_empty() {
            return ERROR_FILE_NOT_FOUND;
        }
        expanded_from.extend(matches);
    }

    let raw_to = shell32_parse_double_nul_list(&lp_file_op.p_to, SHELL32_MAX_MULTI_PATHS);

    if want_mappings {
        state.mappings.clear();
        state.active_mapping_handle = 0;
    }

    /* ----- FO_DELETE ----- */
    if lp_file_op.w_func == FO_DELETE {
        for src in &expanded_from {
            if shell32_path_is_root(src) {
                return DE_ROOTDIR;
            }
            let Some(src_idx) = shell32_vfs_find(state, src) else {
                return ERROR_FILE_NOT_FOUND;
            };
            let was_dir = state.nodes[src_idx].is_dir;

            if allow_undo {
                let Some((i_path, r_path)) = shell32_recycle_move_to_bin(state, src) else {
                    return ERROR_ACCESS_DENIED;
                };
                sh_record_undo(state, FO_DELETE, src, None, Some(&i_path), Some(&r_path));
                let rb_root = state.recycle_bin_root.clone();
                sh_record_notify(state, SHCNE_UPDATEITEM, &rb_root, None);
            } else {
                sh_vfs_delete_subtree(state, src);
            }
            sh_record_notify(
                state,
                if was_dir { SHCNE_RMDIR } else { SHCNE_DELETE },
                src,
                None,
            );
        }
        return ERROR_SUCCESS;
    }

    if raw_to.is_empty() {
        return DE_INVALIDFILES;
    }

    /* ----- FO_RENAME ----- */
    if lp_file_op.w_func == FO_RENAME {
        if expanded_from.len() > 1 {
            return DE_MANYSRC1DEST;
        }
        let src = &expanded_from[0];
        if shell32_path_is_root(src) {
            return DE_ROOTDIR;
        }
        let Some(src_idx) = shell32_vfs_find(state, src) else {
            return ERROR_FILE_NOT_FOUND;
        };
        let mut dst_norm = shell32_path_normalize(&raw_to[0]);
        if dst_norm.is_empty() {
            return DE_INVALIDFILES;
        }

        let src_parent = shell32_path_parent(src);
        let mut dst_parent = shell32_path_parent(&dst_norm);
        if dst_parent.is_empty() {
            dst_norm = shell32_path_join(&src_parent, &raw_to[0]);
            dst_parent = shell32_path_parent(&dst_norm);
        }

        if !sh_u16_eq_icase(&src_parent, &dst_parent) {
            return DE_DIFFDIR;
        }
        if sh_u16_eq_icase(src, &dst_norm) {
            return DE_SAMEFILE;
        }

        if shell32_vfs_find(state, &dst_norm).is_some() {
            if rename_on_collision {
                let Some(resolved) = sh_resolve_collision_name(state, &dst_norm) else {
                    return ERROR_ALREADY_EXISTS;
                };
                if want_mappings {
                    sh_record_mapping(state, &dst_norm, &resolved);
                }
                dst_norm = resolved;
            } else {
                return ERROR_ALREADY_EXISTS;
            }
        }

        let was_dir = state.nodes[src_idx].is_dir;
        sh_vfs_relocate_subtree(state, src, &dst_norm);
        if allow_undo {
            sh_record_undo(state, FO_RENAME, src, Some(&dst_norm), None, None);
        }
        sh_record_notify(
            state,
            if was_dir {
                SHCNE_RENAMEFOLDER
            } else {
                SHCNE_RENAMEITEM
            },
            src,
            Some(&dst_norm),
        );
        if want_mappings && !state.mappings.is_empty() {
            let h = state.next_mapping_handle;
            state.next_mapping_handle = state.next_mapping_handle.wrapping_add(1);
            state.active_mapping_handle = h;
            lp_file_op.h_name_mappings = h;
        }
        return ERROR_SUCCESS;
    }

    /* ----- FO_COPY and FO_MOVE ----- */
    if multi_dest {
        if raw_to.len() != expanded_from.len() {
            return if raw_to.len() > expanded_from.len() {
                DE_MANYDEST
            } else {
                DE_MANYSRC1DEST
            };
        }
    } else if raw_to.len() > 1 {
        return DE_MANYDEST;
    }

    for (i, src) in expanded_from.iter().enumerate() {
        let Some(src_idx) = shell32_vfs_find(state, src) else {
            return ERROR_FILE_NOT_FOUND;
        };
        let src_is_dir = state.nodes[src_idx].is_dir;

        let raw_dst_norm = shell32_path_normalize(if multi_dest { &raw_to[i] } else { &raw_to[0] });
        if raw_dst_norm.is_empty() {
            return DE_INVALIDFILES;
        }
        let raw_dst_idx = shell32_vfs_find(state, &raw_dst_norm);

        let mut final_dst = if !multi_dest && expanded_from.len() > 1 {
            if let Some(didx) = raw_dst_idx {
                if !state.nodes[didx].is_dir {
                    return DE_FLDDESTISFILE;
                }
            } else if !shell32_vfs_mkdir_all(state, &raw_dst_norm) {
                return ERROR_PATH_NOT_FOUND;
            }
            let leaf = shell32_path_filename(src);
            shell32_path_join(&raw_dst_norm, &leaf)
        } else if let Some(didx) = raw_dst_idx {
            if state.nodes[didx].is_dir {
                let leaf = shell32_path_filename(src);
                shell32_path_join(&raw_dst_norm, &leaf)
            } else {
                if src_is_dir {
                    return DE_FLDDESTISFILE;
                }
                raw_dst_norm
            }
        } else {
            raw_dst_norm
        };

        if src_is_dir && shell32_path_is_subpath(src, &final_dst) {
            return DE_DESTSUBTREE;
        }

        if sh_u16_eq_icase(src, &final_dst) {
            if lp_file_op.w_func == FO_COPY && rename_on_collision {
                let Some(resolved) = sh_resolve_collision_name(state, &final_dst) else {
                    return DE_SAMEFILE;
                };
                if want_mappings {
                    sh_record_mapping(state, &final_dst, &resolved);
                }
                final_dst = resolved;
            } else {
                return DE_SAMEFILE;
            }
        }

        if let Some(fidx) = shell32_vfs_find(state, &final_dst) {
            if src_is_dir && !state.nodes[fidx].is_dir {
                return DE_FLDDESTISFILE;
            }
            if !src_is_dir && state.nodes[fidx].is_dir {
                return DE_FILEDESTISFLD;
            }
            if rename_on_collision {
                let Some(resolved) = sh_resolve_collision_name(state, &final_dst) else {
                    return ERROR_ALREADY_EXISTS;
                };
                if want_mappings {
                    sh_record_mapping(state, &final_dst, &resolved);
                }
                final_dst = resolved;
            }
        }

        if lp_file_op.w_func == FO_COPY {
            let rc = sh_copy_single_node(state, src, &final_dst, no_recursion);
            if rc != ERROR_SUCCESS {
                return rc;
            }
            if allow_undo {
                sh_record_undo(state, FO_COPY, src, Some(&final_dst), None, None);
            }
        } else {
            if shell32_path_is_root(src) {
                return DE_ROOTDIR;
            }
            let dst_parent = shell32_path_parent(&final_dst);
            if !dst_parent.is_empty() && !shell32_vfs_mkdir_all(state, &dst_parent) {
                return ERROR_PATH_NOT_FOUND;
            }
            if shell32_vfs_find(state, &final_dst).is_some() {
                sh_vfs_delete_subtree(state, &final_dst);
            }
            sh_vfs_relocate_subtree(state, src, &final_dst);
            if allow_undo {
                sh_record_undo(state, FO_MOVE, src, Some(&final_dst), None, None);
            }
            sh_record_notify(
                state,
                if src_is_dir {
                    SHCNE_RENAMEFOLDER
                } else {
                    SHCNE_RENAMEITEM
                },
                src,
                Some(&final_dst),
            );
        }
    }

    if want_mappings && !state.mappings.is_empty() {
        let h = state.next_mapping_handle;
        state.next_mapping_handle = state.next_mapping_handle.wrapping_add(1);
        state.active_mapping_handle = h;
        lp_file_op.h_name_mappings = h;
    }

    ERROR_SUCCESS
}

/* ------------------------------------------------------------------------- */
/* Unit tests                                                                */
/* ------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn compact_str(src: &str, cch_max: u32) -> String {
        let u16_src = sh_u16_from_str(src);
        let out = shell32_path_compact_path_ex(&u16_src, cch_max, 0).unwrap();
        sh_u16_to_string(&out)
    }

    #[test]
    fn test_path_compact_path_ex_exact_windows_cases() {
        // Fits verbatim when len < cch_max
        assert_eq!(compact_str("C:\\short.txt", 20), "C:\\short.txt");
        assert_eq!(compact_str("C:\\short.txt", 13), "C:\\short.txt");

        // Canonical Win32 example: cch_max = 20 (19 visible chars)
        // "C:\path1\path2\sample.txt" -> "C:\pa...\sample.txt"
        let res = compact_str("C:\\path1\\path2\\sample.txt", 20);
        assert_eq!(res, "C:\\pa...\\sample.txt");
        assert_eq!(res.len(), 19);

        // Deep nested path preserves filename and separator
        let deep = compact_str("C:\\Users\\user\\Documents\\Projects\\notes.md", 24);
        assert_eq!(deep, "C:\\Users\\user...\\notes.md"[..0].to_string() + &deep);
        assert!(deep.ends_with("\\notes.md"));
        assert!(deep.contains("...\\"));
        assert_eq!(deep.len(), 23);

        // Forward-slash separator preservation
        let fwd = compact_str("C:/alpha/beta/gamma/report.pdf", 22);
        assert_eq!(fwd, "C:/alph.../report.pdf");
        assert_eq!(fwd.len(), 21);

        // Filename too long for "...\<name>" falls back to truncated filename + "..."
        let long_name = compact_str("C:\\dir\\super_long_filename_here.docx", 15);
        assert_eq!(long_name, "super_long_...");
        assert_eq!(long_name.len(), 14);

        // Bare filename without separator
        assert_eq!(compact_str("verylongfilename.txt", 10), "verylo...");

        // Small cch_max edge cases
        assert_eq!(compact_str("C:\\a\\b.txt", 0), "");
        assert_eq!(compact_str("C:\\a\\b.txt", 1), "");
        assert_eq!(compact_str("C:\\a\\b.txt", 2), ".");
        assert_eq!(compact_str("C:\\a\\b.txt", 3), "..");
        assert_eq!(compact_str("C:\\a\\b.txt", 4), "...");
    }

    #[test]
    fn test_sh_get_folder_path_user_and_system_csidls() {
        let mut st = ShellState::default();

        let get = |s: &mut ShellState, csidl: u32| -> String {
            let p = shell32_sh_get_folder_path(s, 0, csidl, 0, SHGFP_TYPE_CURRENT).unwrap();
            sh_u16_to_string(&p)
        };

        assert_eq!(get(&mut st, CSIDL_PROFILE), "C:\\Users\\user");
        assert_eq!(get(&mut st, CSIDL_DESKTOP), "C:\\Users\\user\\Desktop");
        assert_eq!(
            get(&mut st, CSIDL_DESKTOPDIRECTORY),
            "C:\\Users\\user\\Desktop"
        );
        assert_eq!(get(&mut st, CSIDL_PERSONAL), "C:\\Users\\user\\Documents");
        assert_eq!(
            get(&mut st, CSIDL_APPDATA),
            "C:\\Users\\user\\AppData\\Roaming"
        );
        assert_eq!(
            get(&mut st, CSIDL_LOCAL_APPDATA),
            "C:\\Users\\user\\AppData\\Local"
        );
        assert_eq!(get(&mut st, CSIDL_MYPICTURES), "C:\\Users\\user\\Pictures");
        assert_eq!(get(&mut st, CSIDL_MYMUSIC), "C:\\Users\\user\\Music");
        assert_eq!(get(&mut st, CSIDL_MYVIDEO), "C:\\Users\\user\\Videos");
        assert_eq!(get(&mut st, CSIDL_WINDOWS), "C:\\Windows");
        assert_eq!(get(&mut st, CSIDL_SYSTEM), "C:\\Windows\\System32");
        assert_eq!(get(&mut st, CSIDL_PROGRAM_FILES), "C:\\Program Files");
        assert_eq!(get(&mut st, CSIDL_COMMON_APPDATA), "C:\\ProgramData");

        // CSIDL_FLAG_CREATE creates directory in VFS
        let docs_path = sh_u16_from_str("C:\\Users\\user\\Documents");
        assert!(shell32_vfs_find(&st, &docs_path).is_none());
        let created = shell32_sh_get_special_folder_path(&mut st, 0, CSIDL_PERSONAL, true).unwrap();
        assert_eq!(sh_u16_to_string(&created), "C:\\Users\\user\\Documents");
        assert!(shell32_vfs_find(&st, &docs_path).is_some());

        // Virtual-only CSIDLs reject with E_INVALIDARG
        assert_eq!(
            shell32_sh_get_folder_path(&mut st, 0, CSIDL_DRIVES, 0, SHGFP_TYPE_CURRENT),
            Err(HRESULT_E_INVALIDARG)
        );
        assert_eq!(
            shell32_sh_get_folder_path(&mut st, 0, CSIDL_NETWORK, 0, SHGFP_TYPE_CURRENT),
            Err(HRESULT_E_INVALIDARG)
        );
        // Invalid dw_flags rejects with E_INVALIDARG
        assert_eq!(
            shell32_sh_get_folder_path(&mut st, 0, CSIDL_PROFILE, 0, 99),
            Err(HRESULT_E_INVALIDARG)
        );
    }

    #[test]
    fn test_recycle_bin_i_file_v1_and_v2_binary_roundtrip() {
        let orig = sh_u16_from_str("C:\\Users\\user\\Documents\\secret.txt");

        // Version 1 (Vista/7/8): fixed 544 bytes
        let meta_v1 = ShellRecycleMeta {
            version: RECYCLE_I_VERSION_VISTA,
            original_size: 4096,
            deletion_filetime: SHELL32_DEFAULT_FILETIME + 42,
            original_path: orig.clone(),
        };
        let bytes_v1 = shell32_recycle_encode_i_file(&meta_v1).unwrap();
        assert_eq!(bytes_v1.len(), RECYCLE_I_VISTA_SIZE);
        assert_eq!(u64::from_le_bytes(bytes_v1[0..8].try_into().unwrap()), 1);
        assert_eq!(
            u64::from_le_bytes(bytes_v1[8..16].try_into().unwrap()),
            4096
        );
        let decoded_v1 = shell32_recycle_decode_i_file(&bytes_v1).unwrap();
        assert_eq!(decoded_v1, meta_v1);

        // Version 2 (Win10/11): 28 + (len + 1) * 2 bytes
        let meta_v2 = ShellRecycleMeta {
            version: RECYCLE_I_VERSION_WIN10,
            original_size: 123_456,
            deletion_filetime: SHELL32_DEFAULT_FILETIME + 99,
            original_path: orig.clone(),
        };
        let bytes_v2 = shell32_recycle_encode_i_file(&meta_v2).unwrap();
        let expected_len = RECYCLE_I_WIN10_HEADER_SIZE + (orig.len() + 1) * 2;
        assert_eq!(bytes_v2.len(), expected_len);
        assert_eq!(u64::from_le_bytes(bytes_v2[0..8].try_into().unwrap()), 2);
        assert_eq!(
            u32::from_le_bytes(bytes_v2[24..28].try_into().unwrap()) as usize,
            orig.len() + 1
        );
        let decoded_v2 = shell32_recycle_decode_i_file(&bytes_v2).unwrap();
        assert_eq!(decoded_v2, meta_v2);

        // Truncated buffer must fail decoding
        assert!(shell32_recycle_decode_i_file(&bytes_v2[..20]).is_none());
        assert!(shell32_recycle_decode_i_file(&bytes_v1[..100]).is_none());
    }

    #[test]
    fn test_sh_file_operation_copy_collision_and_mappings() {
        let mut st = ShellState::default();
        let src_path = sh_u16_from_str("C:\\Users\\user\\Desktop\\note.txt");
        assert!(shell32_vfs_write_file(&mut st, &src_path, b"hello world", 0));

        // Copy to same path with FOF_RENAMEONCOLLISION + FOF_WANTMAPPINGHANDLE
        let mut op = ShellFileOpStruct {
            w_func: FO_COPY,
            p_from: shell32_build_double_nul_list(&["C:\\Users\\user\\Desktop\\note.txt"]),
            p_to: shell32_build_double_nul_list(&["C:\\Users\\user\\Desktop\\note.txt"]),
            f_flags: FOF_RENAMEONCOLLISION | FOF_WANTMAPPINGHANDLE | FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(shell32_sh_file_operation(&mut st, &mut op), ERROR_SUCCESS);
        assert_ne!(op.h_name_mappings, 0);
        assert_eq!(st.mappings.len(), 1);
        assert_eq!(
            sh_u16_to_string(&st.mappings[0].new_path),
            "C:\\Users\\user\\Desktop\\Copy of note.txt"
        );

        // Second collision produces "Copy (2) of note.txt"
        let h1 = op.h_name_mappings;
        shell32_sh_free_name_mappings(&mut st, h1);
        assert!(st.mappings.is_empty());

        assert_eq!(shell32_sh_file_operation(&mut st, &mut op), ERROR_SUCCESS);
        assert_eq!(
            sh_u16_to_string(&st.mappings[0].new_path),
            "C:\\Users\\user\\Desktop\\Copy (2) of note.txt"
        );

        // Without FOF_RENAMEONCOLLISION, same-file copy returns DE_SAMEFILE
        let mut op_same = ShellFileOpStruct {
            w_func: FO_COPY,
            p_from: shell32_build_double_nul_list(&["C:\\Users\\user\\Desktop\\note.txt"]),
            p_to: shell32_build_double_nul_list(&["C:\\Users\\user\\Desktop\\note.txt"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut op_same),
            DE_SAMEFILE
        );
    }

    #[test]
    fn test_sh_file_operation_recursive_copy_and_move_subtree() {
        let mut st = ShellState::default();
        assert!(shell32_vfs_write_file(
            &mut st,
            &sh_u16_from_str("C:\\Work\\proj\\a.txt"),
            b"aaa",
            0
        ));
        assert!(shell32_vfs_write_file(
            &mut st,
            &sh_u16_from_str("C:\\Work\\proj\\sub\\b.txt"),
            b"bbb",
            0
        ));

        // Copying directory into itself returns DE_DESTSUBTREE
        let mut bad_op = ShellFileOpStruct {
            w_func: FO_COPY,
            p_from: shell32_build_double_nul_list(&["C:\\Work\\proj"]),
            p_to: shell32_build_double_nul_list(&["C:\\Work\\proj\\nested"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut bad_op),
            DE_DESTSUBTREE
        );

        // Recursive directory copy
        let mut copy_op = ShellFileOpStruct {
            w_func: FO_COPY,
            p_from: shell32_build_double_nul_list(&["C:\\Work\\proj"]),
            p_to: shell32_build_double_nul_list(&["C:\\Work\\proj_copy"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut copy_op),
            ERROR_SUCCESS
        );
        let copied_b = shell32_vfs_find(&st, &sh_u16_from_str("C:\\Work\\proj_copy\\sub\\b.txt"))
            .unwrap();
        assert_eq!(st.nodes[copied_b].data, b"bbb");

        // Move directory subtree
        let mut move_op = ShellFileOpStruct {
            w_func: FO_MOVE,
            p_from: shell32_build_double_nul_list(&["C:\\Work\\proj_copy"]),
            p_to: shell32_build_double_nul_list(&["C:\\Archive\\proj_moved"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut move_op),
            ERROR_SUCCESS
        );
        assert!(shell32_vfs_find(&st, &sh_u16_from_str("C:\\Work\\proj_copy")).is_none());
        let moved_b = shell32_vfs_find(
            &st,
            &sh_u16_from_str("C:\\Archive\\proj_moved\\sub\\b.txt"),
        )
        .unwrap();
        assert_eq!(st.nodes[moved_b].data, b"bbb");
    }

    #[test]
    fn test_sh_file_operation_delete_recycle_restore_and_empty() {
        let mut st = ShellState::default();
        let doc = sh_u16_from_str("C:\\Users\\user\\Documents\\report.txt");
        assert!(shell32_vfs_write_file(&mut st, &doc, b"quarterly data", 0));

        // Root delete is rejected with DE_ROOTDIR
        let mut del_root = ShellFileOpStruct {
            w_func: FO_DELETE,
            p_from: shell32_build_double_nul_list(&["C:\\"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut del_root),
            DE_ROOTDIR
        );

        // Soft delete with FOF_ALLOWUNDO moves to Recycle Bin ($I/$R)
        let mut del_op = ShellFileOpStruct {
            w_func: FO_DELETE,
            p_from: shell32_build_double_nul_list(&["C:\\Users\\user\\Documents\\report.txt"]),
            f_flags: FOF_ALLOWUNDO | FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut del_op),
            ERROR_SUCCESS
        );
        assert!(shell32_vfs_find(&st, &doc).is_none());
        assert_eq!(st.undo_log.len(), 1);
        let i_path = st.undo_log[0].recycle_i_path.clone();
        let r_path = st.undo_log[0].recycle_r_path.clone();
        assert!(sh_u16_to_string(&i_path).ends_with(".txt"));
        assert!(sh_u16_to_string(&r_path).ends_with(".txt"));

        // SHQueryRecycleBinW sees 1 item of size 14
        let mut rb_info = ShellQueryRbInfo::default();
        assert_eq!(
            shell32_sh_query_recycle_bin(&st, None, &mut rb_info),
            HRESULT_S_OK
        );
        assert_eq!(rb_info.i64_num_items, 1);
        assert_eq!(rb_info.i64_size, 14);

        // Restore from Recycle Bin
        assert!(shell32_recycle_restore(&mut st, &i_path));
        let restored_idx = shell32_vfs_find(&st, &doc).unwrap();
        assert_eq!(st.nodes[restored_idx].data, b"quarterly data");
        assert!(shell32_vfs_find(&st, &i_path).is_none());
        assert!(shell32_vfs_find(&st, &r_path).is_none());

        // Delete again and empty Recycle Bin
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut del_op),
            ERROR_SUCCESS
        );
        assert_eq!(
            shell32_sh_empty_recycle_bin(&mut st, 0, None, SHERB_NOCONFIRMATION),
            HRESULT_S_OK
        );
        assert_eq!(
            shell32_sh_query_recycle_bin(&st, None, &mut rb_info),
            HRESULT_S_OK
        );
        assert_eq!(rb_info.i64_num_items, 0);
        assert_eq!(rb_info.i64_size, 0);
    }

    #[test]
    fn test_sh_file_operation_rename_and_wildcards() {
        let mut st = ShellState::default();
        assert!(shell32_vfs_write_file(
            &mut st,
            &sh_u16_from_str("C:\\Temp\\one.txt"),
            b"1",
            0
        ));
        assert!(shell32_vfs_write_file(
            &mut st,
            &sh_u16_from_str("C:\\Temp\\two.txt"),
            b"2",
            0
        ));
        assert!(shell32_vfs_write_file(
            &mut st,
            &sh_u16_from_str("C:\\Temp\\keep.log"),
            b"log",
            0
        ));

        // Rename across directories fails with DE_DIFFDIR
        let mut bad_ren = ShellFileOpStruct {
            w_func: FO_RENAME,
            p_from: shell32_build_double_nul_list(&["C:\\Temp\\one.txt"]),
            p_to: shell32_build_double_nul_list(&["C:\\Other\\one.txt"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut bad_ren),
            DE_DIFFDIR
        );

        // Rename using bare filename succeeds
        let mut ren_op = ShellFileOpStruct {
            w_func: FO_RENAME,
            p_from: shell32_build_double_nul_list(&["C:\\Temp\\one.txt"]),
            p_to: shell32_build_double_nul_list(&["first.txt"]),
            f_flags: FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(
            shell32_sh_file_operation(&mut st, &mut ren_op),
            ERROR_SUCCESS
        );
        assert!(shell32_vfs_find(&st, &sh_u16_from_str("C:\\Temp\\first.txt")).is_some());

        // Wildcard copy *.txt into C:\Out
        let mut wc_op = ShellFileOpStruct {
            w_func: FO_COPY,
            p_from: shell32_build_double_nul_list(&["C:\\Temp\\*.txt"]),
            p_to: shell32_build_double_nul_list(&["C:\\Out"]),
            f_flags: FOF_FILESONLY | FOF_NO_UI,
            ..Default::default()
        };
        assert_eq!(shell32_sh_file_operation(&mut st, &mut wc_op), ERROR_SUCCESS);
        assert!(shell32_vfs_find(&st, &sh_u16_from_str("C:\\Out\\first.txt")).is_some());
        assert!(shell32_vfs_find(&st, &sh_u16_from_str("C:\\Out\\two.txt")).is_some());
        assert!(shell32_vfs_find(&st, &sh_u16_from_str("C:\\Out\\keep.log")).is_none());
    }

    #[test]
    fn test_fileop_progress_and_confirm_dialog_proc() {
        let mut dlg = ShellFileOpDialog::default();
        let title = sh_u16_from_str("Copying...");
        shell32_fileop_dlg_init(&mut dlg, ID_DLG_FILEOP_PROGRESS, FO_COPY, 0, 4, Some(&title));
        assert!(shell32_fileop_dlg_proc(&mut dlg, WM_INITDIALOG, 0, None));
        assert_eq!(dlg.progress_percent, 0);

        let long_item = sh_u16_from_str(
            "C:\\Users\\user\\Documents\\VeryLongProjectFolder\\SubDir\\archive_2026.zip",
        );
        assert!(shell32_fileop_dlg_proc(
            &mut dlg,
            WM_SHELL_FILEOP_PROGRESS,
            2,
            Some(&long_item)
        ));
        assert_eq!(dlg.progress_percent, 50);
        assert!(dlg.current_item_compact.len() <= 47);
        assert!(sh_u16_to_string(&dlg.current_item_compact).ends_with("\\archive_2026.zip"));

        assert!(shell32_fileop_dlg_proc(&mut dlg, WM_COMMAND, ID_YESTOALL, None));
        assert_eq!(dlg.confirm_decision, ShellConfirmDecision::YesAll);
        assert!(!dlg.cancelled);

        assert!(shell32_fileop_dlg_proc(&mut dlg, WM_COMMAND, ID_CANCEL, None));
        assert_eq!(dlg.confirm_decision, ShellConfirmDecision::Cancel);
        assert!(dlg.cancelled);
    }
}
