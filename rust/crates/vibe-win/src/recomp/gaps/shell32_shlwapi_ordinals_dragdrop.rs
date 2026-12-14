#![forbid(unsafe_code)]

//! Uncovered `shell32.dll` and `shlwapi.dll` subsystem surface:
//!
//! - `shell32.dll` ordinal dispatch table (`#18 ILClone`, `#61 RunFileDlg`, `#64 DriveType`,
//!   `#75 PathYetAnotherMakeUniqueName`, `#100 SHRestricted`, `#152 ILGetSize`, `#155 ILFree`,
//!   `#162 SHSimpleIDListFromPath`, `#195 SHFree`, `#680 IsUserAnAdmin`, and related ordinals).
//! - `ShellAboutW` / `ShellAboutA` with authentic `RecompDialogSpec` and modal dialog state.
//! - `RunFileDlg` (`shell32!#61`) with authentic `RecompDialogSpec`, MRU history, and execution state.
//! - Full `WM_DROPFILES` / `HDROP` drag-and-drop (`DragAcceptFiles`, `DragQueryFileW/A`,
//!   `DragQueryPoint`, `DragFinish`, wire-format `DROPFILES` serializer/parser).
//! - `SHGetSpecialFolderPathW`, `SHAddToRecentDocs`, `SHCreateItemFromParsingName`,
//!   `Shell_NotifyIconW`, `SHGetPathFromIDListA/W`, `SHGetDesktopFolder`,
//!   `SHParseDisplayName`, and `SHBindToParent`.
//! - `shlwapi.dll` ordinal dispatch table (`#8 SHAllocShared`, `#9 SHLockShared`,
//!   `#10 SHUnlockShared`, `#11 SHFreeShared`, `#16 SHMapHandle`, `#437 IsOS`, and related ordinals).
//! - `shlwapi.dll` HKCU-with-HKLM-fallback user-specific registry APIs (`SHRegOpenUSKeyW/A`,
//!   `SHRegCreateUSKeyW`, `SHRegQueryUSValueW/A`, `SHRegGetUSValueW/A`, `SHRegSetUSValueW/A`,
//!   `SHRegWriteUSValueW`, `SHRegGetBoolUSValueW/A`, `SHRegDeleteUSValueW`, `SHRegEnumUSValueW`,
//!   `SHRegCloseUSKey`, `SHOpenRegStream2W`).
//! - `shlwapi.dll` string, formatting, and path helpers (`SHStrDupW/A`, `wnsprintfW/A`,
//!   `PathFileExistsW/A`, `PathRemoveArgsW`, `PathRemoveBlanksW`, `PathUnquoteSpacesW`,
//!   `PathQuoteSpacesW`, `PathIsNetworkPathW`, `PathAddBackslashW`, `PathRemoveBackslashW`,
//!   `PathStripToRootW`, `PathSkipRootW`, `PathIsUNCW`, `PathIsURLW`, `PathGetDriveNumberW`,
//!   `PathBuildRootW`, `PathRenameExtensionW`, `PathRemoveExtensionW`, `PathCommonPrefixW`,
//!   `PathCompactPathExW`, `StrChrW/A`, `StrChrIW`, `StrRChrW`, `StrStrW`, `StrStrIW`,
//!   `StrCmpNW`, `StrCmpNIW/A`, `StrCatBuffW`, `StrCpyNW`, `StrTrimW`, `StrPBrkW`,
//!   `StrToIntW/A`, `StrToIntExW`, `StrToInt64ExW`).

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use crate::recomp::{
    DialogBaseUnits, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};

// ============================================================================
// Common Win32 / HRESULT / Error Constants
// ============================================================================

pub const S_OK: u32 = 0x0000_0000;
pub const S_FALSE: u32 = 0x0000_0001;
pub const E_NOTIMPL: u32 = 0x8000_4001;
pub const E_NOINTERFACE: u32 = 0x8000_4002;
pub const E_POINTER: u32 = 0x8000_4003;
pub const E_FAIL: u32 = 0x8000_4005;
pub const E_ACCESSDENIED: u32 = 0x8007_0005;
pub const E_OUTOFMEMORY: u32 = 0x8007_000E;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const HRESULT_ERROR_FILE_NOT_FOUND: u32 = 0x8007_0002;
pub const HRESULT_ERROR_PATH_NOT_FOUND: u32 = 0x8007_0003;

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_PATH_NOT_FOUND: u32 = 3;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_MORE_DATA: u32 = 234;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;

pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_DROPFILES: u32 = 0x0233;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// ============================================================================
// ShellAboutW / ShellAboutA Dialog Spec and State Machine
// ============================================================================

pub const IDD_SHELL_ABOUT: u32 = 14352;
pub const IDC_ABOUT_ICON: u32 = 13097;
pub const IDC_ABOUT_APPNAME: u32 = 13098;
pub const IDC_ABOUT_VERSION: u32 = 13099;
pub const IDC_ABOUT_COPYRIGHT: u32 = 13100;
pub const IDC_ABOUT_OTHERSTUFF: u32 = 13101;
pub const IDC_ABOUT_DIVIDER: u32 = 13102;
pub const IDC_ABOUT_LICENSE_TO: u32 = 13103;
pub const IDC_ABOUT_USER_NAME: u32 = 13104;
pub const IDC_ABOUT_ORG_NAME: u32 = 13105;
pub const IDC_ABOUT_MEMORY: u32 = 13106;

pub const DLG_SHELL_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_ICON,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003, // WS_CHILD | WS_VISIBLE | SS_ICON
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_ABOUT_APPNAME,
        class_name: "STATIC",
        text: "Microsoft Windows",
        style: 0x5002_0000,
        ex_style: 0,
        x: 42,
        y: 10,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version 5.1 (Build 2600.xpsp_sp3_gdr: Service Pack 3)",
        style: 0x5002_0000,
        ex_style: 0,
        x: 42,
        y: 22,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright (C) 1981-2001 Microsoft Corporation",
        style: 0x5002_0000,
        ex_style: 0,
        x: 42,
        y: 34,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_OTHERSTUFF,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0,
        x: 42,
        y: 48,
        cx: 210,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_ABOUT_LICENSE_TO,
        class_name: "STATIC",
        text: "This product is licensed under the terms of the End-User License Agreement to:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 42,
        y: 74,
        cx: 210,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_ABOUT_USER_NAME,
        class_name: "STATIC",
        text: "Windows User",
        style: 0x5002_0000,
        ex_style: 0,
        x: 50,
        y: 92,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_ORG_NAME,
        class_name: "STATIC",
        text: "",
        style: 0x5002_0000,
        ex_style: 0,
        x: 50,
        y: 103,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_DIVIDER,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0010, // SS_ETCHEDHORZ
        ex_style: 0,
        x: 42,
        y: 118,
        cx: 210,
        cy: 1,
    },
    RecompControlSpec {
        id: IDC_ABOUT_MEMORY,
        class_name: "STATIC",
        text: "Physical memory available to Windows: 523,760 KB",
        style: 0x5002_0000,
        ex_style: 0,
        x: 42,
        y: 124,
        cx: 210,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001, // WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON
        ex_style: 0,
        x: 202,
        y: 142,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SHELL_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SHELL_ABOUT,
    title: "About Windows",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0080, // DS_MODALFRAME | WS_POPUP | WS_CAPTION | WS_SYSMENU
    ex_style: 0,
    x: 20,
    y: 20,
    cx: 262,
    cy: 164,
    controls: DLG_SHELL_ABOUT_CONTROLS,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellAboutConfig {
    pub os_version_line: String,
    pub registered_owner: String,
    pub registered_org: String,
    pub total_phys_kb: u64,
}

impl Default for ShellAboutConfig {
    fn default() -> Self {
        Self {
            os_version_line: "Version 5.1 (Build 2600.xpsp_sp3_gdr: Service Pack 3)".to_string(),
            registered_owner: "User".to_string(),
            registered_org: "Workgroup".to_string(),
            total_phys_kb: 523_760,
        }
    }
}

#[derive(Clone, Debug)]
pub struct ShellAboutDialog {
    pub parent_hwnd: u32,
    pub icon_handle: u32,
    pub tree: RecompDialogTree,
    pub dismissed: bool,
    pub end_dialog_code: i32,
}

impl ShellAboutDialog {
    /// Instantiates the `ShellAboutW` dialog following Win32 `#`-delimiter rules:
    /// if `sz_app` contains `"Title#Banner"`, the caption becomes `"About Title"` and
    /// the top app label becomes `"Banner"`.
    pub fn create(
        parent_hwnd: u32,
        sz_app: &str,
        sz_other_stuff: Option<&str>,
        h_icon: u32,
        cfg: &ShellAboutConfig,
        base_hwnd: u32,
    ) -> Self {
        let (title_part, banner_part) = match sz_app.split_once('#') {
            Some((t, b)) => (t, b),
            None => (sz_app, sz_app),
        };
        let mut tree =
            RecompDialogTree::from_spec(&DLG_SHELL_ABOUT, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        tree.title = if title_part.is_empty() {
            "About Windows".to_string()
        } else {
            format!("About {}", title_part)
        };
        tree.set_dlg_item_text(IDC_ABOUT_APPNAME, banner_part);
        tree.set_dlg_item_text(IDC_ABOUT_VERSION, cfg.os_version_line.clone());
        tree.set_dlg_item_text(IDC_ABOUT_OTHERSTUFF, sz_other_stuff.unwrap_or(""));
        tree.set_dlg_item_text(IDC_ABOUT_USER_NAME, cfg.registered_owner.clone());
        tree.set_dlg_item_text(IDC_ABOUT_ORG_NAME, cfg.registered_org.clone());
        tree.set_dlg_item_text(
            IDC_ABOUT_MEMORY,
            format!(
                "Physical memory available to Windows: {} KB",
                format_thousands(cfg.total_phys_kb)
            ),
        );
        Self {
            parent_hwnd,
            icon_handle: h_icon,
            tree,
            dismissed: false,
            end_dialog_code: 0,
        }
    }

    pub fn handle_message(&mut self, msg: u32, wparam: u32) -> bool {
        match msg {
            WM_INITDIALOG => true,
            WM_COMMAND => {
                let cmd_id = wparam & 0xFFFF;
                if cmd_id == IDOK || cmd_id == IDCANCEL {
                    self.dismissed = true;
                    self.end_dialog_code = cmd_id as i32;
                    return true;
                }
                false
            }
            WM_CLOSE => {
                self.dismissed = true;
                self.end_dialog_code = IDCANCEL as i32;
                true
            }
            _ => false,
        }
    }
}

fn format_thousands(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    let len = digits.len();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

// ============================================================================
// RunFileDlg (shell32!#61) Dialog Spec and State Machine
// ============================================================================

pub const IDD_RUN_FILE: u32 = 1003;
pub const IDC_RUN_ICON: u32 = 12297;
pub const IDC_RUN_PROMPT: u32 = 12289;
pub const IDC_RUN_OPEN_LABEL: u32 = 12305;
pub const IDC_RUN_COMBO: u32 = 12298;
pub const IDC_RUN_BROWSE: u32 = 12288;

pub const RFF_NOBROWSE: u32 = 0x0001;
pub const RFF_NODEFAULT: u32 = 0x0002;
pub const RFF_CALCDIRECTORY: u32 = 0x0004;
pub const RFF_NOLABEL: u32 = 0x0008;
pub const RFF_NOSEPMEM: u32 = 0x0020;

pub const DLG_RUN_FILE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RUN_ICON,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003,
        ex_style: 0,
        x: 7,
        y: 11,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_RUN_PROMPT,
        class_name: "STATIC",
        text: "Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.",
        style: 0x5002_0000,
        ex_style: 0,
        x: 36,
        y: 11,
        cx: 182,
        cy: 24,
    },
    RecompControlSpec {
        id: IDC_RUN_OPEN_LABEL,
        class_name: "STATIC",
        text: "&Open:",
        style: 0x5002_0000,
        ex_style: 0,
        x: 7,
        y: 42,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RUN_COMBO,
        class_name: "EDIT",
        text: "",
        style: 0x5001_0080,
        ex_style: 0x0000_0200,
        x: 36,
        y: 40,
        cx: 183,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: 0x5001_0001,
        ex_style: 0,
        x: 62,
        y: 63,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x5001_0000,
        ex_style: 0,
        x: 116,
        y: 63,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RUN_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: 0x5001_0000,
        ex_style: 0,
        x: 170,
        y: 63,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_RUN_FILE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RUN_FILE,
    title: "Run",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 227,
    cy: 85,
    controls: DLG_RUN_FILE_CONTROLS,
};

#[derive(Clone, Debug)]
pub struct RunFileDlgState {
    pub parent_hwnd: u32,
    pub working_dir: String,
    pub flags: u32,
    pub tree: RecompDialogTree,
    pub mru_history: Vec<String>,
    pub submitted_command: Option<String>,
    pub dismissed: bool,
    pub end_dialog_code: i32,
}

impl RunFileDlgState {
    pub fn create(
        parent_hwnd: u32,
        working_dir: Option<&str>,
        title: Option<&str>,
        prompt: Option<&str>,
        flags: u32,
        mru: &[String],
        base_hwnd: u32,
    ) -> Self {
        let mut tree =
            RecompDialogTree::from_spec(&DLG_RUN_FILE, base_hwnd, DialogBaseUnits::MS_SHELL_DLG_8);
        if let Some(t) = title {
            tree.title = t.to_string();
        }
        if let Some(p) = prompt {
            tree.set_dlg_item_text(IDC_RUN_PROMPT, p);
        }
        if (flags & RFF_NOBROWSE) != 0 {
            if let Some(btn) = tree.children.iter_mut().find(|c| c.control_id == IDC_RUN_BROWSE) {
                btn.visible = false;
                btn.enabled = false;
            }
        }
        if (flags & RFF_NOLABEL) != 0 {
            if let Some(lbl) = tree
                .children
                .iter_mut()
                .find(|c| c.control_id == IDC_RUN_OPEN_LABEL)
            {
                lbl.visible = false;
            }
        }
        if (flags & RFF_NODEFAULT) == 0 {
            if let Some(first) = mru.first() {
                tree.set_dlg_item_text(IDC_RUN_COMBO, first.clone());
            }
        }
        Self {
            parent_hwnd,
            working_dir: working_dir.unwrap_or("C:\\").to_string(),
            flags,
            tree,
            mru_history: mru.to_vec(),
            submitted_command: None,
            dismissed: false,
            end_dialog_code: 0,
        }
    }

    pub fn set_command_text(&mut self, cmd: &str) {
        self.tree.set_dlg_item_text(IDC_RUN_COMBO, cmd);
    }

    pub fn handle_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            IDOK => {
                let text = self
                    .tree
                    .get_dlg_item_text(IDC_RUN_COMBO)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if text.is_empty() {
                    return false;
                }
                self.mru_history
                    .retain(|entry| !entry.eq_ignore_ascii_case(&text));
                self.mru_history.insert(0, text.clone());
                self.submitted_command = Some(text);
                self.dismissed = true;
                self.end_dialog_code = IDOK as i32;
                true
            }
            IDCANCEL => {
                self.dismissed = true;
                self.end_dialog_code = IDCANCEL as i32;
                true
            }
            _ => false,
        }
    }
}

// ============================================================================
// WM_DROPFILES / HDROP Drag-and-Drop Subsystem
// ============================================================================

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DropPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DropFilesPayload {
    pub pt: DropPoint,
    pub in_non_client: bool,
    pub wide: bool,
    pub files: Vec<String>,
}

impl DropFilesPayload {
    /// Serializes to the authentic Win32 `DROPFILES` binary layout:
    /// 20-byte header (`pFiles=20, pt.x, pt.y, fNC, fWide`) followed by a
    /// double-NUL-terminated UTF-16LE or ANSI path list.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut buf = Vec::with_capacity(64);
        buf.extend_from_slice(&20u32.to_le_bytes()); // pFiles
        buf.extend_from_slice(&self.pt.x.to_le_bytes());
        buf.extend_from_slice(&self.pt.y.to_le_bytes());
        buf.extend_from_slice(&(if self.in_non_client { 1u32 } else { 0u32 }).to_le_bytes());
        buf.extend_from_slice(&(if self.wide { 1u32 } else { 0u32 }).to_le_bytes());
        if self.wide {
            for f in &self.files {
                for unit in f.encode_utf16() {
                    buf.extend_from_slice(&unit.to_le_bytes());
                }
                buf.extend_from_slice(&0u16.to_le_bytes());
            }
            buf.extend_from_slice(&0u16.to_le_bytes());
        } else {
            for f in &self.files {
                for b in f.bytes() {
                    buf.push(if b == 0 { b'?' } else { b });
                }
                buf.push(0);
            }
            buf.push(0);
        }
        buf
    }

    /// Parses a Win32 `DROPFILES` binary buffer back into its structured payload.
    pub fn from_bytes(raw: &[u8]) -> Option<Self> {
        if raw.len() < 20 {
            return None;
        }
        let p_files = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
        let x = i32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]);
        let y = i32::from_le_bytes([raw[8], raw[9], raw[10], raw[11]]);
        let f_nc = u32::from_le_bytes([raw[12], raw[13], raw[14], raw[15]]) != 0;
        let f_wide = u32::from_le_bytes([raw[16], raw[17], raw[18], raw[19]]) != 0;
        if p_files < 20 || p_files > raw.len() {
            return None;
        }
        let mut files = Vec::new();
        let data = &raw[p_files..];
        if f_wide {
            let mut units = Vec::with_capacity(data.len() / 2);
            let mut i = 0;
            while i + 1 < data.len() {
                units.push(u16::from_le_bytes([data[i], data[i + 1]]));
                i += 2;
            }
            let mut cur = 0;
            while cur < units.len() && units[cur] != 0 {
                let start = cur;
                while cur < units.len() && units[cur] != 0 {
                    cur += 1;
                }
                files.push(String::from_utf16_lossy(&units[start..cur]));
                if cur < units.len() {
                    cur += 1; // skip NUL terminator
                }
            }
        } else {
            let mut cur = 0;
            while cur < data.len() && data[cur] != 0 {
                let start = cur;
                while cur < data.len() && data[cur] != 0 {
                    cur += 1;
                }
                files.push(String::from_utf8_lossy(&data[start..cur]).into_owned());
                if cur < data.len() {
                    cur += 1;
                }
            }
        }
        Some(Self {
            pt: DropPoint { x, y },
            in_non_client: f_nc,
            wide: f_wide,
            files,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingDropMessage {
    pub hwnd: u32,
    pub msg: u32,
    pub hdrop: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DragQueryResult {
    /// Return value of `DragQueryFileW` / `DragQueryFileA`.
    pub return_count: u32,
    /// Path copied into caller's buffer (empty when querying count or required length).
    pub copied_text: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct DragDropManager {
    accepting_windows: BTreeSet<u32>,
    drops: BTreeMap<u32, Vec<u8>>,
    pending_messages: VecDeque<PendingDropMessage>,
    next_hdrop: u32,
}

impl DragDropManager {
    pub fn new() -> Self {
        Self {
            accepting_windows: BTreeSet::new(),
            drops: BTreeMap::new(),
            pending_messages: VecDeque::new(),
            next_hdrop: 0x2000_0001,
        }
    }

    /// `shell32!DragAcceptFiles(HWND hWnd, BOOL fAccept)`.
    pub fn drag_accept_files(&mut self, hwnd: u32, accept: bool) {
        if accept {
            self.accepting_windows.insert(hwnd);
        } else {
            self.accepting_windows.remove(&hwnd);
        }
    }

    pub fn is_accepting_files(&self, hwnd: u32) -> bool {
        self.accepting_windows.contains(&hwnd)
    }

    /// Allocates an `HDROP` handle backed by a serialized `DROPFILES` block.
    pub fn create_hdrop(
        &mut self,
        files: &[&str],
        pt: DropPoint,
        in_non_client: bool,
        wide: bool,
    ) -> u32 {
        let payload = DropFilesPayload {
            pt,
            in_non_client,
            wide,
            files: files.iter().map(|s| (*s).to_string()).collect(),
        };
        let handle = self.next_hdrop;
        self.next_hdrop = self.next_hdrop.wrapping_add(4);
        self.drops.insert(handle, payload.to_bytes());
        handle
    }

    /// Posts `WM_DROPFILES` to `hwnd` if `hwnd` has called `DragAcceptFiles(hwnd, true)`.
    pub fn post_drop_files(
        &mut self,
        hwnd: u32,
        files: &[&str],
        pt: DropPoint,
        in_non_client: bool,
    ) -> Option<u32> {
        if !self.accepting_windows.contains(&hwnd) {
            return None;
        }
        let hdrop = self.create_hdrop(files, pt, in_non_client, true);
        self.pending_messages.push_back(PendingDropMessage {
            hwnd,
            msg: WM_DROPFILES,
            hdrop,
        });
        Some(hdrop)
    }

    pub fn pop_drop_message(&mut self) -> Option<PendingDropMessage> {
        self.pending_messages.pop_front()
    }

    pub fn raw_dropfiles(&self, hdrop: u32) -> Option<&[u8]> {
        self.drops.get(&hdrop).map(Vec::as_slice)
    }

    /// `shell32!DragQueryFileW(HDROP hDrop, UINT iFile, LPWSTR lpszFile, UINT cch)`.
    pub fn drag_query_file_w(
        &self,
        hdrop: u32,
        i_file: u32,
        cch_buf: usize,
    ) -> DragQueryResult {
        let Some(raw) = self.drops.get(&hdrop) else {
            return DragQueryResult {
                return_count: 0,
                copied_text: None,
            };
        };
        let Some(payload) = DropFilesPayload::from_bytes(raw) else {
            return DragQueryResult {
                return_count: 0,
                copied_text: None,
            };
        };
        if i_file == 0xFFFF_FFFF {
            return DragQueryResult {
                return_count: payload.files.len() as u32,
                copied_text: None,
            };
        }
        let Some(path) = payload.files.get(i_file as usize) else {
            return DragQueryResult {
                return_count: 0,
                copied_text: None,
            };
        };
        let utf16: Vec<u16> = path.encode_utf16().collect();
        if cch_buf == 0 {
            return DragQueryResult {
                return_count: utf16.len() as u32,
                copied_text: None,
            };
        }
        let copy_len = utf16.len().min(cch_buf.saturating_sub(1));
        let copied = String::from_utf16_lossy(&utf16[..copy_len]);
        DragQueryResult {
            return_count: copy_len as u32,
            copied_text: Some(copied),
        }
    }

    /// `shell32!DragQueryFileA(HDROP hDrop, UINT iFile, LPSTR lpszFile, UINT cch)`.
    pub fn drag_query_file_a(
        &self,
        hdrop: u32,
        i_file: u32,
        cch_buf: usize,
    ) -> DragQueryResult {
        let Some(raw) = self.drops.get(&hdrop) else {
            return DragQueryResult {
                return_count: 0,
                copied_text: None,
            };
        };
        let Some(payload) = DropFilesPayload::from_bytes(raw) else {
            return DragQueryResult {
                return_count: 0,
                copied_text: None,
            };
        };
        if i_file == 0xFFFF_FFFF {
            return DragQueryResult {
                return_count: payload.files.len() as u32,
                copied_text: None,
            };
        }
        let Some(path) = payload.files.get(i_file as usize) else {
            return DragQueryResult {
                return_count: 0,
                copied_text: None,
            };
        };
        let bytes = path.as_bytes();
        if cch_buf == 0 {
            return DragQueryResult {
                return_count: bytes.len() as u32,
                copied_text: None,
            };
        }
        let copy_len = bytes.len().min(cch_buf.saturating_sub(1));
        let copied = String::from_utf8_lossy(&bytes[..copy_len]).into_owned();
        DragQueryResult {
            return_count: copy_len as u32,
            copied_text: Some(copied),
        }
    }

    /// `shell32!DragQueryPoint(HDROP hDrop, POINT *ppt) -> BOOL`.
    /// Returns `Some((pt, in_client_area))` where `in_client_area` is `true` when `!fNC`.
    pub fn drag_query_point(&self, hdrop: u32) -> Option<(DropPoint, bool)> {
        let raw = self.drops.get(&hdrop)?;
        let payload = DropFilesPayload::from_bytes(raw)?;
        Some((payload.pt, !payload.in_non_client))
    }

    /// `shell32!DragFinish(HDROP hDrop)`.
    pub fn drag_finish(&mut self, hdrop: u32) -> bool {
        self.drops.remove(&hdrop).is_some()
    }
}

// ============================================================================
// PIDL (ITEMIDLIST), Shell Namespace, IShellFolder, and IShellItem
// ============================================================================

pub const SHITEM_TYPE_ROOT: u8 = 0x1F;
pub const SHITEM_TYPE_DRIVE: u8 = 0x2F;
pub const SHITEM_TYPE_FOLDER: u8 = 0x31;
pub const SHITEM_TYPE_FILE: u8 = 0x32;

pub const SFGAO_CANCOPY: u32 = 0x0000_0001;
pub const SFGAO_CANMOVE: u32 = 0x0000_0002;
pub const SFGAO_CANLINK: u32 = 0x0000_0004;
pub const SFGAO_CANRENAME: u32 = 0x0000_0010;
pub const SFGAO_CANDELETE: u32 = 0x0000_0020;
pub const SFGAO_HASPROPSHEET: u32 = 0x0000_0040;
pub const SFGAO_FILESYSTEM: u32 = 0x4000_0000;
pub const SFGAO_FOLDER: u32 = 0x2000_0000;
pub const SFGAO_HASSUBFOLDER: u32 = 0x8000_0000;
pub const SFGAO_READONLY: u32 = 0x0004_0000;
pub const SFGAO_HIDDEN: u32 = 0x0008_0000;

pub const SIGDN_NORMALDISPLAY: u32 = 0x0000_0000;
pub const SIGDN_PARENTRELATIVEPARSING: u32 = 0x8001_8001;
pub const SIGDN_DESKTOPABSOLUTEPARSING: u32 = 0x8002_8000;
pub const SIGDN_FILESYSPATH: u32 = 0x8005_8000;
pub const SIGDN_URL: u32 = 0x8006_8000;

/// Authentic binary `ITEMIDLIST` (sequence of `[u16 cb][u8 abID[cb-2]]` terminated by `0x0000`).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ItemIdList {
    pub bytes: Vec<u8>,
}

impl ItemIdList {
    /// Empty desktop root PIDL (`[0x00, 0x00]`).
    pub fn desktop_root() -> Self {
        Self {
            bytes: vec![0, 0],
        }
    }

    pub fn is_empty_root(&self) -> bool {
        self.bytes.len() < 2 || u16::from_le_bytes([self.bytes[0], self.bytes[1]]) == 0
    }

    /// `shell32!#152 ILGetSize`: total byte size including the 2-byte zero terminator.
    pub fn il_get_size(&self) -> u32 {
        let mut offset = 0usize;
        while offset + 2 <= self.bytes.len() {
            let cb = u16::from_le_bytes([self.bytes[offset], self.bytes[offset + 1]]) as usize;
            if cb == 0 {
                return (offset + 2) as u32;
            }
            if cb < 2 || offset + cb > self.bytes.len() {
                break;
            }
            offset += cb;
        }
        self.bytes.len() as u32
    }

    /// `shell32!#18 ILClone`.
    pub fn il_clone(&self) -> Self {
        Self {
            bytes: self.bytes.clone(),
        }
    }

    /// `shell32!#19 ILCloneFirst`: clones only the first `SHITEMID` + 2-byte terminator.
    pub fn il_clone_first(&self) -> Self {
        if self.bytes.len() < 2 {
            return Self::desktop_root();
        }
        let cb = u16::from_le_bytes([self.bytes[0], self.bytes[1]]) as usize;
        if cb < 2 || cb > self.bytes.len() {
            return Self::desktop_root();
        }
        let mut out = Vec::with_capacity(cb + 2);
        out.extend_from_slice(&self.bytes[..cb]);
        out.extend_from_slice(&[0, 0]);
        Self { bytes: out }
    }

    /// `shell32!#153 ILGetNext`: returns the tail PIDL after skipping the first `SHITEMID`.
    pub fn il_get_next(&self) -> Option<Self> {
        if self.bytes.len() < 2 {
            return None;
        }
        let cb = u16::from_le_bytes([self.bytes[0], self.bytes[1]]) as usize;
        if cb < 2 || cb > self.bytes.len() {
            return None;
        }
        Some(Self {
            bytes: self.bytes[cb..].to_vec(),
        })
    }

    /// `shell32!#16 ILFindLastID`: returns a PIDL containing only the final `SHITEMID`.
    pub fn il_find_last_id(&self) -> Self {
        let mut offset = 0usize;
        let mut last_offset = 0usize;
        while offset + 2 <= self.bytes.len() {
            let cb = u16::from_le_bytes([self.bytes[offset], self.bytes[offset + 1]]) as usize;
            if cb == 0 || cb < 2 || offset + cb > self.bytes.len() {
                break;
            }
            last_offset = offset;
            offset += cb;
        }
        Self {
            bytes: self.bytes[last_offset..].to_vec(),
        }
    }

    /// `shell32!#17 ILRemoveLastID`: removes the final `SHITEMID` in place.
    pub fn il_remove_last_id(&mut self) -> bool {
        let mut offset = 0usize;
        let mut last_offset = None;
        while offset + 2 <= self.bytes.len() {
            let cb = u16::from_le_bytes([self.bytes[offset], self.bytes[offset + 1]]) as usize;
            if cb == 0 || cb < 2 || offset + cb > self.bytes.len() {
                break;
            }
            last_offset = Some(offset);
            offset += cb;
        }
        if let Some(pos) = last_offset {
            self.bytes.truncate(pos);
            self.bytes.extend_from_slice(&[0, 0]);
            true
        } else {
            false
        }
    }

    /// `shell32!#25 ILCombine`: concatenates `parent` and `child` PIDLs.
    pub fn il_combine(parent: &Self, child: &Self) -> Self {
        let parent_len = parent.il_get_size().saturating_sub(2) as usize;
        let child_len = child.il_get_size() as usize;
        let mut out = Vec::with_capacity(parent_len + child_len);
        out.extend_from_slice(&parent.bytes[..parent_len.min(parent.bytes.len())]);
        out.extend_from_slice(&child.bytes[..child_len.min(child.bytes.len())]);
        if out.len() < 2 {
            out.extend_from_slice(&[0, 0]);
        }
        Self { bytes: out }
    }

    /// `shell32!#21 ILIsEqual`.
    pub fn il_is_equal(&self, other: &Self) -> bool {
        let a = self.il_get_size() as usize;
        let b = other.il_get_size() as usize;
        a == b && self.bytes[..a.min(self.bytes.len())] == other.bytes[..b.min(other.bytes.len())]
    }

    /// `shell32!#162 SHSimpleIDListFromPath`: builds a synthetic filesystem PIDL without I/O.
    pub fn from_simple_path(path: &str) -> Self {
        let normalized = path.trim().replace('/', "\\");
        if normalized.is_empty() {
            return Self::desktop_root();
        }
        let mut bytes = Vec::new();
        let parts: Vec<&str> = normalized.split('\\').filter(|s| !s.is_empty()).collect();
        let total = parts.len();
        for (idx, part) in parts.iter().enumerate() {
            let item_type = if idx == 0 && part.len() == 2 && part.as_bytes()[1] == b':' {
                SHITEM_TYPE_DRIVE
            } else if idx + 1 == total && part.contains('.') {
                SHITEM_TYPE_FILE
            } else {
                SHITEM_TYPE_FOLDER
            };
            let segment_text = if item_type == SHITEM_TYPE_DRIVE {
                format!("{}\\", part.to_ascii_uppercase())
            } else {
                (*part).to_string()
            };
            let raw_name = segment_text.as_bytes();
            let cb = (2 + 1 + raw_name.len() + 1) as u16;
            bytes.extend_from_slice(&cb.to_le_bytes());
            bytes.push(item_type);
            bytes.extend_from_slice(raw_name);
            bytes.push(0);
        }
        bytes.extend_from_slice(&[0, 0]);
        Self { bytes }
    }

    /// `shell32!SHGetPathFromIDListW`.
    pub fn to_path_w(&self) -> Option<String> {
        if self.is_empty_root() {
            return None;
        }
        let mut segments = Vec::new();
        let mut offset = 0usize;
        while offset + 2 <= self.bytes.len() {
            let cb = u16::from_le_bytes([self.bytes[offset], self.bytes[offset + 1]]) as usize;
            if cb == 0 {
                break;
            }
            if cb < 4 || offset + cb > self.bytes.len() {
                return None;
            }
            let item_type = self.bytes[offset + 2];
            if item_type == SHITEM_TYPE_ROOT {
                offset += cb;
                continue;
            }
            let payload = &self.bytes[offset + 3..offset + cb];
            let nul_pos = payload.iter().position(|&b| b == 0).unwrap_or(payload.len());
            let name = String::from_utf8_lossy(&payload[..nul_pos]).into_owned();
            segments.push(name);
            offset += cb;
        }
        if segments.is_empty() {
            return None;
        }
        let mut out = String::new();
        for seg in segments {
            if out.is_empty() {
                out.push_str(&seg);
            } else {
                if !out.ends_with('\\') {
                    out.push('\\');
                }
                out.push_str(seg.trim_start_matches('\\'));
            }
        }
        Some(out)
    }

    /// `shell32!SHGetPathFromIDListA`: returns NUL-free ANSI byte vector.
    pub fn to_path_a(&self) -> Option<Vec<u8>> {
        self.to_path_w().map(|s| {
            s.chars()
                .map(|c| if c.is_ascii() { c as u8 } else { b'?' })
                .collect()
        })
    }
}

/// Shell memory allocator backing `shell32!#196 SHAlloc`, `shell32!#195 SHFree`,
/// and `shell32!#155 ILFree`.
#[derive(Clone, Debug, Default)]
pub struct ShellAllocator {
    blocks: BTreeMap<u32, Vec<u8>>,
    next_ptr: u32,
}

impl ShellAllocator {
    pub fn new() -> Self {
        Self {
            blocks: BTreeMap::new(),
            next_ptr: 0x3000_0010,
        }
    }

    pub fn sh_alloc(&mut self, size: usize) -> u32 {
        let ptr = self.next_ptr;
        let stride = (size.max(16) + 15) & !15;
        self.next_ptr = self.next_ptr.wrapping_add(stride as u32);
        self.blocks.insert(ptr, vec![0u8; size]);
        ptr
    }

    pub fn alloc_pidl(&mut self, pidl: &ItemIdList) -> u32 {
        let ptr = self.sh_alloc(pidl.bytes.len());
        if let Some(buf) = self.blocks.get_mut(&ptr) {
            buf.copy_from_slice(&pidl.bytes);
        }
        ptr
    }

    pub fn get_pidl(&self, ptr: u32) -> Option<ItemIdList> {
        self.blocks.get(&ptr).map(|b| ItemIdList { bytes: b.clone() })
    }

    /// `shell32!#195 SHFree` and `shell32!#155 ILFree`.
    pub fn sh_free(&mut self, ptr: u32) -> bool {
        if ptr == 0 {
            return true;
        }
        self.blocks.remove(&ptr).is_some()
    }

    pub fn live_allocations(&self) -> usize {
        self.blocks.len()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellItem {
    pub pidl: ItemIdList,
    pub parsing_name: String,
    pub display_name: String,
    pub attributes: u32,
}

impl ShellItem {
    pub fn get_display_name(&self, sigdn: u32) -> Result<String, u32> {
        match sigdn {
            SIGDN_NORMALDISPLAY => Ok(self.display_name.clone()),
            SIGDN_PARENTRELATIVEPARSING => Ok(self.display_name.clone()),
            SIGDN_DESKTOPABSOLUTEPARSING | SIGDN_FILESYSPATH => Ok(self.parsing_name.clone()),
            SIGDN_URL => {
                let slash = self.parsing_name.replace('\\', "/");
                Ok(format!("file:///{}", slash))
            }
            _ => Err(E_INVALIDARG),
        }
    }

    pub fn get_attributes(&self, mask: u32) -> u32 {
        self.attributes & mask
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellFolderRef {
    pub path: String,
    pub pidl: ItemIdList,
}

// ============================================================================
// CSIDL Special Folders, SHAddToRecentDocs, and Shell_NotifyIconW
// ============================================================================

pub const CSIDL_DESKTOP: u32 = 0x0000;
pub const CSIDL_PROGRAMS: u32 = 0x0002;
pub const CSIDL_PERSONAL: u32 = 0x0005;
pub const CSIDL_FAVORITES: u32 = 0x0006;
pub const CSIDL_STARTUP: u32 = 0x0007;
pub const CSIDL_RECENT: u32 = 0x0008;
pub const CSIDL_SENDTO: u32 = 0x0009;
pub const CSIDL_STARTMENU: u32 = 0x000B;
pub const CSIDL_MYMUSIC: u32 = 0x000D;
pub const CSIDL_MYVIDEO: u32 = 0x000E;
pub const CSIDL_DESKTOPDIRECTORY: u32 = 0x0010;
pub const CSIDL_FONTS: u32 = 0x0014;
pub const CSIDL_TEMPLATES: u32 = 0x0015;
pub const CSIDL_COMMON_STARTMENU: u32 = 0x0016;
pub const CSIDL_COMMON_PROGRAMS: u32 = 0x0017;
pub const CSIDL_COMMON_STARTUP: u32 = 0x0018;
pub const CSIDL_COMMON_DESKTOPDIRECTORY: u32 = 0x0019;
pub const CSIDL_APPDATA: u32 = 0x001A;
pub const CSIDL_LOCAL_APPDATA: u32 = 0x001C;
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
pub const CSIDL_COMMON_TEMPLATES: u32 = 0x002D;
pub const CSIDL_COMMON_DOCUMENTS: u32 = 0x002E;
pub const CSIDL_ADMINTOOLS: u32 = 0x0030;
pub const CSIDL_FLAG_CREATE: u32 = 0x8000;
pub const CSIDL_FLAG_MASK: u32 = 0xFF00;

pub const SHARD_PIDL: u32 = 0x0000_0001;
pub const SHARD_PATHA: u32 = 0x0000_0002;
pub const SHARD_PATHW: u32 = 0x0000_0003;
pub const SHARD_APPIDINFO: u32 = 0x0000_0004;
pub const SHARD_LINK: u32 = 0x0000_0006;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RecentDocInput {
    Pidl(ItemIdList),
    PathA(Vec<u8>),
    PathW(String),
}

// Shell_NotifyIconW constants and data structures
pub const NIM_ADD: u32 = 0x0000_0000;
pub const NIM_MODIFY: u32 = 0x0000_0001;
pub const NIM_DELETE: u32 = 0x0000_0002;
pub const NIM_SETFOCUS: u32 = 0x0000_0003;
pub const NIM_SETVERSION: u32 = 0x0000_0004;

pub const NIF_MESSAGE: u32 = 0x0000_0001;
pub const NIF_ICON: u32 = 0x0000_0002;
pub const NIF_TIP: u32 = 0x0000_0004;
pub const NIF_STATE: u32 = 0x0000_0008;
pub const NIF_INFO: u32 = 0x0000_0010;
pub const NIF_GUID: u32 = 0x0000_0020;

pub const NIS_HIDDEN: u32 = 0x0000_0001;
pub const NIS_SHAREDICON: u32 = 0x0000_0002;

pub const NOTIFYICON_VERSION: u32 = 3;
pub const NOTIFYICON_VERSION_4: u32 = 4;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NotifyIconDataW {
    pub hwnd: u32,
    pub u_id: u32,
    pub u_flags: u32,
    pub u_callback_message: u32,
    pub h_icon: u32,
    pub sz_tip: String,
    pub dw_state: u32,
    pub dw_state_mask: u32,
    pub sz_info: String,
    pub u_timeout_or_version: u32,
    pub sz_info_title: String,
    pub dw_info_flags: u32,
    pub guid_item: [u8; 16],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayIconEntry {
    pub hwnd: u32,
    pub u_id: u32,
    pub callback_message: u32,
    pub h_icon: u32,
    pub tip: String,
    pub state: u32,
    pub version: u32,
    pub last_balloon_title: String,
    pub last_balloon_body: String,
    pub last_balloon_flags: u32,
    pub focused: bool,
}

#[derive(Clone, Debug, Default)]
pub struct TrayIconManager {
    icons: BTreeMap<(u32, u32), TrayIconEntry>,
}

impl TrayIconManager {
    pub fn new() -> Self {
        Self {
            icons: BTreeMap::new(),
        }
    }

    /// `shell32!Shell_NotifyIconW(DWORD dwMessage, PNOTIFYICONDATAW lpData) -> BOOL`.
    pub fn shell_notify_icon_w(&mut self, dw_message: u32, data: &NotifyIconDataW) -> bool {
        let key = (data.hwnd, data.u_id);
        match dw_message {
            NIM_ADD => {
                if data.hwnd == 0 || self.icons.contains_key(&key) {
                    return false;
                }
                let entry = TrayIconEntry {
                    hwnd: data.hwnd,
                    u_id: data.u_id,
                    callback_message: if (data.u_flags & NIF_MESSAGE) != 0 {
                        data.u_callback_message
                    } else {
                        0
                    },
                    h_icon: if (data.u_flags & NIF_ICON) != 0 {
                        data.h_icon
                    } else {
                        0
                    },
                    tip: if (data.u_flags & NIF_TIP) != 0 {
                        truncate_chars(&data.sz_tip, 127)
                    } else {
                        String::new()
                    },
                    state: if (data.u_flags & NIF_STATE) != 0 {
                        data.dw_state & data.dw_state_mask
                    } else {
                        0
                    },
                    version: 0,
                    last_balloon_title: if (data.u_flags & NIF_INFO) != 0 {
                        truncate_chars(&data.sz_info_title, 63)
                    } else {
                        String::new()
                    },
                    last_balloon_body: if (data.u_flags & NIF_INFO) != 0 {
                        truncate_chars(&data.sz_info, 255)
                    } else {
                        String::new()
                    },
                    last_balloon_flags: if (data.u_flags & NIF_INFO) != 0 {
                        data.dw_info_flags
                    } else {
                        0
                    },
                    focused: false,
                };
                self.icons.insert(key, entry);
                true
            }
            NIM_MODIFY => {
                let Some(entry) = self.icons.get_mut(&key) else {
                    return false;
                };
                if (data.u_flags & NIF_MESSAGE) != 0 {
                    entry.callback_message = data.u_callback_message;
                }
                if (data.u_flags & NIF_ICON) != 0 {
                    entry.h_icon = data.h_icon;
                }
                if (data.u_flags & NIF_TIP) != 0 {
                    entry.tip = truncate_chars(&data.sz_tip, 127);
                }
                if (data.u_flags & NIF_STATE) != 0 {
                    entry.state =
                        (entry.state & !data.dw_state_mask) | (data.dw_state & data.dw_state_mask);
                }
                if (data.u_flags & NIF_INFO) != 0 {
                    entry.last_balloon_title = truncate_chars(&data.sz_info_title, 63);
                    entry.last_balloon_body = truncate_chars(&data.sz_info, 255);
                    entry.last_balloon_flags = data.dw_info_flags;
                }
                true
            }
            NIM_DELETE => self.icons.remove(&key).is_some(),
            NIM_SETFOCUS => {
                if !self.icons.contains_key(&key) {
                    return false;
                }
                for (k, entry) in self.icons.iter_mut() {
                    entry.focused = *k == key;
                }
                true
            }
            NIM_SETVERSION => {
                let Some(entry) = self.icons.get_mut(&key) else {
                    return false;
                };
                if data.u_timeout_or_version == 0
                    || data.u_timeout_or_version == NOTIFYICON_VERSION
                    || data.u_timeout_or_version == NOTIFYICON_VERSION_4
                {
                    entry.version = data.u_timeout_or_version;
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    pub fn get(&self, hwnd: u32, u_id: u32) -> Option<&TrayIconEntry> {
        self.icons.get(&(hwnd, u_id))
    }

    pub fn visible_count(&self) -> usize {
        self.icons
            .values()
            .filter(|e| (e.state & NIS_HIDDEN) == 0)
            .count()
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

// ============================================================================
// Shell Restrictions (shell32!#100 SHRestricted) and Drive Types (#64 DriveType)
// ============================================================================

pub const REST_NONE: u32 = 0x0000_0000;
pub const REST_NORUN: u32 = 0x0000_0001;
pub const REST_NOCLOSE: u32 = 0x0000_0002;
pub const REST_NOSAVESET: u32 = 0x0000_0004;
pub const REST_NOFILEMENU: u32 = 0x0000_0008;
pub const REST_NOSETFOLDERS: u32 = 0x0000_0010;
pub const REST_NOSETTASKBAR: u32 = 0x0000_0020;
pub const REST_NODESKTOP: u32 = 0x0000_0040;
pub const REST_NOFIND: u32 = 0x0000_0080;
pub const REST_NODRIVES: u32 = 0x0000_0100;
pub const REST_NODRIVEAUTORUN: u32 = 0x0000_0200;
pub const REST_NODRIVETYPEAUTORUN: u32 = 0x0000_0400;
pub const REST_NONETHOOD: u32 = 0x0000_0800;
pub const REST_STARTBANNER: u32 = 0x0000_1000;
pub const REST_RESTRICTRUN: u32 = 0x0000_2000;
pub const REST_NOPRINTERTABS: u32 = 0x0000_4000;
pub const REST_NOPRINTERDELETE: u32 = 0x0000_8000;
pub const REST_NOPRINTERADD: u32 = 0x0001_0000;
pub const REST_NOSTARTMENUSUBFOLDERS: u32 = 0x0002_0000;
pub const REST_MYDOCSONNET: u32 = 0x0004_0000;
pub const REST_NOEXITTODOS: u32 = 0x0008_0000;

pub const DRIVE_UNKNOWN: u32 = 0;
pub const DRIVE_NO_ROOT_DIR: u32 = 1;
pub const DRIVE_REMOVABLE: u32 = 2;
pub const DRIVE_FIXED: u32 = 3;
pub const DRIVE_REMOTE: u32 = 4;
pub const DRIVE_CDROM: u32 = 5;
pub const DRIVE_RAMDISK: u32 = 6;

// ============================================================================
// shlwapi.dll Shared Memory (#8, #9, #10, #11, #16) and IsOS (#437)
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq)]
struct SharedMemEntry {
    owner_pid: u32,
    data: Vec<u8>,
    lock_count: u32,
}

#[derive(Clone, Debug, Default)]
pub struct ShSharedMemoryTable {
    entries: BTreeMap<u32, SharedMemEntry>,
    next_handle: u32,
}

impl ShSharedMemoryTable {
    pub fn new() -> Self {
        Self {
            entries: BTreeMap::new(),
            next_handle: 0x4100_0001,
        }
    }

    /// `shlwapi!#8 SHAllocShared(const void *pvData, DWORD dwSize, DWORD dwProcessId)`.
    pub fn sh_alloc_shared(&mut self, data: Option<&[u8]>, size: usize, pid: u32) -> u32 {
        let mut buf = vec![0u8; size];
        if let Some(src) = data {
            let copy_len = src.len().min(size);
            buf[..copy_len].copy_from_slice(&src[..copy_len]);
        }
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        self.entries.insert(
            handle,
            SharedMemEntry {
                owner_pid: pid,
                data: buf,
                lock_count: 0,
            },
        );
        handle
    }

    /// `shlwapi!#9 SHLockShared(HANDLE hData, DWORD dwProcessId)`.
    pub fn sh_lock_shared(&mut self, handle: u32, pid: u32) -> Option<&mut [u8]> {
        let entry = self.entries.get_mut(&handle)?;
        if entry.owner_pid != pid && pid != 0 {
            return None;
        }
        entry.lock_count = entry.lock_count.saturating_add(1);
        Some(entry.data.as_mut_slice())
    }

    /// `shlwapi!#10 SHUnlockShared(void *pvData)`.
    pub fn sh_unlock_shared(&mut self, handle: u32) -> bool {
        let Some(entry) = self.entries.get_mut(&handle) else {
            return false;
        };
        if entry.lock_count == 0 {
            return false;
        }
        entry.lock_count -= 1;
        true
    }

    /// `shlwapi!#11 SHFreeShared(HANDLE hData, DWORD dwProcessId)`.
    pub fn sh_free_shared(&mut self, handle: u32, pid: u32) -> bool {
        let Some(entry) = self.entries.get(&handle) else {
            return false;
        };
        if entry.owner_pid != pid && pid != 0 {
            return false;
        }
        self.entries.remove(&handle).is_some()
    }

    /// `shlwapi!#16 SHMapHandle(HANDLE h, DWORD dwProcSrc, DWORD dwProcDest, DWORD dwDesiredAccess, DWORD dwFlags)`.
    /// Duplicates a shared memory handle from `src_pid` into `dst_pid`.
    pub fn sh_map_handle(
        &mut self,
        handle: u32,
        src_pid: u32,
        dst_pid: u32,
        _desired_access: u32,
        options: u32,
    ) -> Option<u32> {
        let entry = self.entries.get(&handle)?;
        if entry.owner_pid != src_pid && src_pid != 0 {
            return None;
        }
        let cloned_data = entry.data.clone();
        // DUPLICATE_CLOSE_SOURCE = 0x0000_0001
        if (options & 0x0000_0001) != 0 {
            self.entries.remove(&handle);
        }
        Some(self.sh_alloc_shared(Some(&cloned_data), cloned_data.len(), dst_pid))
    }

    pub fn lock_count(&self, handle: u32) -> Option<u32> {
        self.entries.get(&handle).map(|e| e.lock_count)
    }
}

// IsOS (shlwapi!#437) constants
pub const OS_WINDOWS: u32 = 0;
pub const OS_NT: u32 = 1;
pub const OS_WIN95ORGREATER: u32 = 2;
pub const OS_NT4ORGREATER: u32 = 3;
pub const OS_WIN98ORGREATER: u32 = 5;
pub const OS_WIN98_GOLD: u32 = 6;
pub const OS_WIN2000ORGREATER: u32 = 7;
pub const OS_WIN2000PRO: u32 = 8;
pub const OS_WIN2000SERVER: u32 = 9;
pub const OS_WIN2000ADVSERVER: u32 = 10;
pub const OS_WIN2000DATACENTER: u32 = 11;
pub const OS_WIN2000TERMINAL: u32 = 12;
pub const OS_EMBEDDED: u32 = 13;
pub const OS_TERMINALCLIENT: u32 = 14;
pub const OS_TERMINALREMOTEADMIN: u32 = 15;
pub const OS_WIN95_GOLD: u32 = 16;
pub const OS_MEORGREATER: u32 = 17;
pub const OS_XPORGREATER: u32 = 18;
pub const OS_HOME: u32 = 19;
pub const OS_PROFESSIONAL: u32 = 20;
pub const OS_DATACENTER: u32 = 21;
pub const OS_ADVSERVER: u32 = 22;
pub const OS_SERVER: u32 = 23;
pub const OS_TERMINALSERVER: u32 = 24;
pub const OS_PERSONALTERMINALSERVER: u32 = 25;
pub const OS_FASTUSERSWITCHING: u32 = 26;
pub const OS_WELCOMELOGONUI: u32 = 27;
pub const OS_DOMAINMEMBER: u32 = 28;
pub const OS_ANYSERVER: u32 = 29;
pub const OS_WOW6432: u32 = 30;
pub const OS_WEBSERVER: u32 = 31;
pub const OS_SMALLBUSINESSSERVER: u32 = 32;
pub const OS_TABLETPC: u32 = 33;
pub const OS_SERVERADMINUI: u32 = 34;
pub const OS_MEDIACENTER: u32 = 35;
pub const OS_APPLIANCE: u32 = 36;
pub const OS_VISTAORGREATER: u32 = 38;
pub const OS_WIN7ORGREATER: u32 = 40;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OsProductType {
    Workstation,
    Server,
    DomainController,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OsVersionProfile {
    pub is_nt: bool,
    pub major: u32,
    pub minor: u32,
    pub build: u32,
    pub product_type: OsProductType,
    pub is_home: bool,
    pub is_wow64: bool,
    pub is_domain_member: bool,
    pub is_terminal_server: bool,
    pub fast_user_switching: bool,
    pub welcome_logon_ui: bool,
}

impl Default for OsVersionProfile {
    fn default() -> Self {
        Self::winxp_pro_sp3()
    }
}

impl OsVersionProfile {
    pub fn winxp_pro_sp3() -> Self {
        Self {
            is_nt: true,
            major: 5,
            minor: 1,
            build: 2600,
            product_type: OsProductType::Workstation,
            is_home: false,
            is_wow64: false,
            is_domain_member: false,
            is_terminal_server: false,
            fast_user_switching: true,
            welcome_logon_ui: true,
        }
    }

    pub fn win2000_pro() -> Self {
        Self {
            is_nt: true,
            major: 5,
            minor: 0,
            build: 2195,
            product_type: OsProductType::Workstation,
            is_home: false,
            is_wow64: false,
            is_domain_member: false,
            is_terminal_server: false,
            fast_user_switching: false,
            welcome_logon_ui: false,
        }
    }

    pub fn win7_pro() -> Self {
        Self {
            is_nt: true,
            major: 6,
            minor: 1,
            build: 7601,
            product_type: OsProductType::Workstation,
            is_home: false,
            is_wow64: false,
            is_domain_member: false,
            is_terminal_server: false,
            fast_user_switching: true,
            welcome_logon_ui: true,
        }
    }

    fn version_at_least(&self, maj: u32, min: u32) -> bool {
        (self.major, self.minor) >= (maj, min)
    }

    /// `shlwapi!#437 IsOS(DWORD dwOS) -> BOOL`.
    pub fn is_os(&self, dw_os: u32) -> bool {
        let is_server = !matches!(self.product_type, OsProductType::Workstation);
        match dw_os {
            OS_WINDOWS => !self.is_nt,
            OS_NT => self.is_nt,
            OS_WIN95ORGREATER => !self.is_nt && self.version_at_least(4, 0),
            OS_NT4ORGREATER => self.is_nt && self.version_at_least(4, 0),
            OS_WIN98ORGREATER => !self.is_nt && self.version_at_least(4, 10),
            OS_WIN98_GOLD => !self.is_nt && self.major == 4 && self.minor == 10,
            OS_WIN2000ORGREATER => self.is_nt && self.version_at_least(5, 0),
            OS_WIN2000PRO => self.is_nt && self.major == 5 && self.minor == 0 && !is_server,
            OS_WIN2000SERVER => self.is_nt && self.major == 5 && self.minor == 0 && is_server,
            OS_WIN2000ADVSERVER | OS_WIN2000DATACENTER | OS_WIN2000TERMINAL => false,
            OS_EMBEDDED | OS_TERMINALCLIENT | OS_TERMINALREMOTEADMIN => false,
            OS_WIN95_GOLD => !self.is_nt && self.major == 4 && self.minor == 0,
            OS_MEORGREATER => !self.is_nt && self.version_at_least(4, 90),
            OS_XPORGREATER => self.is_nt && self.version_at_least(5, 1),
            OS_HOME => self.is_nt && !is_server && self.is_home,
            OS_PROFESSIONAL => self.is_nt && !is_server && !self.is_home,
            OS_SERVER | OS_ANYSERVER => self.is_nt && is_server,
            OS_DATACENTER | OS_ADVSERVER | OS_WEBSERVER | OS_SMALLBUSINESSSERVER => false,
            OS_TERMINALSERVER => self.is_terminal_server,
            OS_PERSONALTERMINALSERVER => self.is_nt && !is_server && self.fast_user_switching,
            OS_FASTUSERSWITCHING => self.fast_user_switching,
            OS_WELCOMELOGONUI => self.welcome_logon_ui,
            OS_DOMAINMEMBER => self.is_domain_member,
            OS_WOW6432 => self.is_wow64,
            OS_TABLETPC | OS_SERVERADMINUI | OS_MEDIACENTER | OS_APPLIANCE => false,
            OS_VISTAORGREATER => self.is_nt && self.version_at_least(6, 0),
            OS_WIN7ORGREATER => self.is_nt && self.version_at_least(6, 1),
            _ => false,
        }
    }
}

// ============================================================================
// shlwapi.dll HKCU-with-HKLM-fallback User-Specific Registry (SHReg*US*)
// ============================================================================

pub const HKEY_CLASSES_ROOT: u32 = 0x8000_0000;
pub const HKEY_CURRENT_USER: u32 = 0x8000_0001;
pub const HKEY_LOCAL_MACHINE: u32 = 0x8000_0002;
pub const HKEY_USERS: u32 = 0x8000_0003;

pub const REG_NONE: u32 = 0;
pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_BINARY: u32 = 3;
pub const REG_DWORD: u32 = 4;
pub const REG_MULTI_SZ: u32 = 7;
pub const REG_QWORD: u32 = 11;

pub const SHREGDEL_DEFAULT: u32 = 0x0000_0000;
pub const SHREGDEL_HKCU: u32 = 0x0000_0001;
pub const SHREGDEL_HKLM: u32 = 0x0000_0010;
pub const SHREGDEL_BOTH: u32 = 0x0000_0011;

pub const SHREGENUM_DEFAULT: u32 = 0x0000_0000;
pub const SHREGENUM_HKCU: u32 = 0x0000_0001;
pub const SHREGENUM_HKLM: u32 = 0x0000_0010;
pub const SHREGENUM_BOTH: u32 = 0x0000_0011;

pub const SHREGSET_HKCU: u32 = 0x0000_0001;
pub const SHREGSET_FORCE_HKCU: u32 = 0x0000_0002;
pub const SHREGSET_HKLM: u32 = 0x0000_0004;
pub const SHREGSET_FORCE_HKLM: u32 = 0x0000_0008;
pub const SHREGSET_DEFAULT: u32 = SHREGSET_FORCE_HKCU | SHREGSET_HKLM;

pub const STGM_READ: u32 = 0x0000_0000;
pub const STGM_WRITE: u32 = 0x0000_0001;
pub const STGM_READWRITE: u32 = 0x0000_0002;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RegValue {
    Sz(String),
    ExpandSz(String),
    Binary(Vec<u8>),
    Dword(u32),
    MultiSz(Vec<String>),
    Qword(u64),
}

impl RegValue {
    pub fn reg_type(&self) -> u32 {
        match self {
            Self::Sz(_) => REG_SZ,
            Self::ExpandSz(_) => REG_EXPAND_SZ,
            Self::Binary(_) => REG_BINARY,
            Self::Dword(_) => REG_DWORD,
            Self::MultiSz(_) => REG_MULTI_SZ,
            Self::Qword(_) => REG_QWORD,
        }
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        match self {
            Self::Sz(s) | Self::ExpandSz(s) => {
                let mut out = Vec::with_capacity((s.len() + 1) * 2);
                for u in s.encode_utf16() {
                    out.extend_from_slice(&u.to_le_bytes());
                }
                out.extend_from_slice(&0u16.to_le_bytes());
                out
            }
            Self::Binary(b) => b.clone(),
            Self::Dword(v) => v.to_le_bytes().to_vec(),
            Self::Qword(v) => v.to_le_bytes().to_vec(),
            Self::MultiSz(list) => {
                let mut out = Vec::new();
                for item in list {
                    for u in item.encode_utf16() {
                        out.extend_from_slice(&u.to_le_bytes());
                    }
                    out.extend_from_slice(&0u16.to_le_bytes());
                }
                out.extend_from_slice(&0u16.to_le_bytes());
                out
            }
        }
    }
}

#[derive(Clone, Debug, Default)]
struct RegKeyNode {
    /// Lowercase value name -> (original_name, value).
    values: BTreeMap<String, (String, RegValue)>,
}

#[derive(Clone, Debug)]
struct OpenUsKey {
    subkey_path: String,
    has_hkcu: bool,
    has_hklm: bool,
    ignore_hkcu: bool,
}

#[derive(Clone, Debug)]
pub struct RegStream {
    pub hive: u32,
    pub subkey: String,
    pub value_name: String,
    pub mode: u32,
    pub data: Vec<u8>,
    pub cursor: usize,
    pub dirty: bool,
}

impl RegStream {
    pub fn read(&mut self, max_bytes: usize) -> Vec<u8> {
        if self.cursor >= self.data.len() {
            return Vec::new();
        }
        let end = (self.cursor + max_bytes).min(self.data.len());
        let slice = self.data[self.cursor..end].to_vec();
        self.cursor = end;
        slice
    }

    pub fn write(&mut self, bytes: &[u8]) -> Result<usize, u32> {
        if (self.mode & (STGM_WRITE | STGM_READWRITE)) == 0 {
            return Err(E_ACCESSDENIED);
        }
        let end = self.cursor + bytes.len();
        if end > self.data.len() {
            self.data.resize(end, 0);
        }
        self.data[self.cursor..end].copy_from_slice(bytes);
        self.cursor = end;
        self.dirty = true;
        Ok(bytes.len())
    }

    pub fn seek(&mut self, pos: usize) -> usize {
        self.cursor = pos;
        self.cursor
    }

    pub fn size(&self) -> usize {
        self.data.len()
    }
}

#[derive(Clone, Debug, Default)]
pub struct ShRegUsStore {
    hkcu: BTreeMap<String, RegKeyNode>,
    hklm: BTreeMap<String, RegKeyNode>,
    open_keys: BTreeMap<u32, OpenUsKey>,
    next_handle: u32,
}

fn norm_reg_path(path: &str) -> String {
    path.trim()
        .trim_matches('\\')
        .replace('/', "\\")
        .to_ascii_lowercase()
}

fn join_reg_path(base: &str, sub: &str) -> String {
    let b = norm_reg_path(base);
    let s = norm_reg_path(sub);
    if b.is_empty() {
        s
    } else if s.is_empty() {
        b
    } else {
        format!("{}\\{}", b, s)
    }
}

impl ShRegUsStore {
    pub fn new() -> Self {
        Self {
            hkcu: BTreeMap::new(),
            hklm: BTreeMap::new(),
            open_keys: BTreeMap::new(),
            next_handle: 0x5200_0001,
        }
    }

    pub fn set_hive_value(&mut self, hive: u32, subkey: &str, value_name: &str, value: RegValue) {
        let key_path = norm_reg_path(subkey);
        let target = if hive == HKEY_LOCAL_MACHINE {
            &mut self.hklm
        } else {
            &mut self.hkcu
        };
        let node = target.entry(key_path).or_default();
        node.values
            .insert(value_name.to_ascii_lowercase(), (value_name.to_string(), value));
    }

    pub fn get_hive_value(&self, hive: u32, subkey: &str, value_name: &str) -> Option<&RegValue> {
        let key_path = norm_reg_path(subkey);
        let target = if hive == HKEY_LOCAL_MACHINE {
            &self.hklm
        } else {
            &self.hkcu
        };
        target
            .get(&key_path)
            .and_then(|n| n.values.get(&value_name.to_ascii_lowercase()))
            .map(|(_, v)| v)
    }

    /// `shlwapi!SHRegOpenUSKeyW(LPCWSTR pszPath, REGSAM samDesired, HUSKEY hRelativeUSKey, PHUSKEY phNewUSKey, BOOL fIgnoreHKCU)`.
    pub fn sh_reg_open_us_key_w(
        &mut self,
        psz_path: &str,
        _sam_desired: u32,
        h_relative_us_key: Option<u32>,
        f_ignore_hkcu: bool,
    ) -> Result<u32, u32> {
        let full_path = if let Some(rel) = h_relative_us_key {
            let Some(parent) = self.open_keys.get(&rel) else {
                return Err(ERROR_INVALID_HANDLE);
            };
            join_reg_path(&parent.subkey_path, psz_path)
        } else {
            norm_reg_path(psz_path)
        };
        let has_hkcu = !f_ignore_hkcu && self.hkcu.contains_key(&full_path);
        let has_hklm = self.hklm.contains_key(&full_path);
        if !has_hkcu && !has_hklm {
            return Err(ERROR_FILE_NOT_FOUND);
        }
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        self.open_keys.insert(
            handle,
            OpenUsKey {
                subkey_path: full_path,
                has_hkcu,
                has_hklm,
                ignore_hkcu: f_ignore_hkcu,
            },
        );
        Ok(handle)
    }

    /// `shlwapi!SHRegOpenUSKeyA`.
    pub fn sh_reg_open_us_key_a(
        &mut self,
        psz_path: &[u8],
        sam_desired: u32,
        h_relative_us_key: Option<u32>,
        f_ignore_hkcu: bool,
    ) -> Result<u32, u32> {
        let s = String::from_utf8_lossy(psz_path);
        self.sh_reg_open_us_key_w(&s, sam_desired, h_relative_us_key, f_ignore_hkcu)
    }

    /// `shlwapi!SHRegCreateUSKeyW`.
    pub fn sh_reg_create_us_key_w(
        &mut self,
        psz_path: &str,
        _sam_desired: u32,
        h_relative_us_key: Option<u32>,
        dw_flags: u32,
    ) -> Result<u32, u32> {
        let full_path = if let Some(rel) = h_relative_us_key {
            let Some(parent) = self.open_keys.get(&rel) else {
                return Err(ERROR_INVALID_HANDLE);
            };
            join_reg_path(&parent.subkey_path, psz_path)
        } else {
            norm_reg_path(psz_path)
        };
        let mut created_hkcu = false;
        let mut created_hklm = false;
        if (dw_flags & (SHREGSET_HKCU | SHREGSET_FORCE_HKCU)) != 0 {
            self.hkcu.entry(full_path.clone()).or_default();
            created_hkcu = true;
        }
        if (dw_flags & (SHREGSET_HKLM | SHREGSET_FORCE_HKLM)) != 0 {
            self.hklm.entry(full_path.clone()).or_default();
            created_hklm = true;
        }
        if !created_hkcu && !created_hklm {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(4);
        self.open_keys.insert(
            handle,
            OpenUsKey {
                subkey_path: full_path,
                has_hkcu: created_hkcu,
                has_hklm: created_hklm,
                ignore_hkcu: false,
            },
        );
        Ok(handle)
    }

    /// `shlwapi!SHRegQueryUSValueW`.
    pub fn sh_reg_query_us_value_w(
        &self,
        h_us_key: u32,
        psz_value: &str,
        f_ignore_hkcu: bool,
        default_data: Option<RegValue>,
    ) -> Result<RegValue, u32> {
        let Some(open) = self.open_keys.get(&h_us_key) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        let val_key = psz_value.to_ascii_lowercase();
        let skip_hkcu = f_ignore_hkcu || open.ignore_hkcu;
        if !skip_hkcu && open.has_hkcu {
            if let Some(node) = self.hkcu.get(&open.subkey_path) {
                if let Some((_, val)) = node.values.get(&val_key) {
                    return Ok(val.clone());
                }
            }
        }
        if open.has_hklm {
            if let Some(node) = self.hklm.get(&open.subkey_path) {
                if let Some((_, val)) = node.values.get(&val_key) {
                    return Ok(val.clone());
                }
            }
        }
        if let Some(def) = default_data {
            return Ok(def);
        }
        Err(ERROR_FILE_NOT_FOUND)
    }

    /// `shlwapi!SHRegGetUSValueW`: one-shot HKCU-with-HKLM-fallback query.
    pub fn sh_reg_get_us_value_w(
        &mut self,
        psz_sub_key: &str,
        psz_value: &str,
        f_ignore_hkcu: bool,
        default_data: Option<RegValue>,
    ) -> Result<RegValue, u32> {
        match self.sh_reg_open_us_key_w(psz_sub_key, 0x20019, None, f_ignore_hkcu) {
            Ok(h) => {
                let res = self.sh_reg_query_us_value_w(h, psz_value, f_ignore_hkcu, default_data);
                let _ = self.sh_reg_close_us_key(h);
                res
            }
            Err(err) => {
                if let Some(def) = default_data {
                    Ok(def)
                } else {
                    Err(err)
                }
            }
        }
    }

    /// `shlwapi!SHRegGetUSValueA`.
    pub fn sh_reg_get_us_value_a(
        &mut self,
        psz_sub_key: &[u8],
        psz_value: &[u8],
        f_ignore_hkcu: bool,
        default_data: Option<RegValue>,
    ) -> Result<RegValue, u32> {
        let sub = String::from_utf8_lossy(psz_sub_key);
        let val = String::from_utf8_lossy(psz_value);
        self.sh_reg_get_us_value_w(&sub, &val, f_ignore_hkcu, default_data)
    }

    /// `shlwapi!SHRegWriteUSValueW`: writes to an open `HUSKEY` honoring `SHREGSET_*` flags.
    pub fn sh_reg_write_us_value_w(
        &mut self,
        h_us_key: u32,
        psz_value: &str,
        value: RegValue,
        dw_flags: u32,
    ) -> u32 {
        let Some(open) = self.open_keys.get(&h_us_key).cloned() else {
            return ERROR_INVALID_HANDLE;
        };
        let mut wrote = false;
        let val_key = psz_value.to_ascii_lowercase();
        if (dw_flags & SHREGSET_FORCE_HKCU) != 0 {
            let node = self.hkcu.entry(open.subkey_path.clone()).or_default();
            node.values
                .insert(val_key.clone(), (psz_value.to_string(), value.clone()));
            if let Some(o) = self.open_keys.get_mut(&h_us_key) {
                o.has_hkcu = true;
            }
            wrote = true;
        } else if (dw_flags & SHREGSET_HKCU) != 0 {
            let exists = self
                .hkcu
                .get(&open.subkey_path)
                .map(|n| n.values.contains_key(&val_key))
                .unwrap_or(false);
            if !exists {
                let node = self.hkcu.entry(open.subkey_path.clone()).or_default();
                node.values
                    .insert(val_key.clone(), (psz_value.to_string(), value.clone()));
                if let Some(o) = self.open_keys.get_mut(&h_us_key) {
                    o.has_hkcu = true;
                }
                wrote = true;
            }
        }
        if (dw_flags & SHREGSET_FORCE_HKLM) != 0 {
            let node = self.hklm.entry(open.subkey_path.clone()).or_default();
            node.values
                .insert(val_key.clone(), (psz_value.to_string(), value.clone()));
            if let Some(o) = self.open_keys.get_mut(&h_us_key) {
                o.has_hklm = true;
            }
            wrote = true;
        } else if (dw_flags & SHREGSET_HKLM) != 0 {
            let exists = self
                .hklm
                .get(&open.subkey_path)
                .map(|n| n.values.contains_key(&val_key))
                .unwrap_or(false);
            if !exists {
                let node = self.hklm.entry(open.subkey_path.clone()).or_default();
                node.values
                    .insert(val_key, (psz_value.to_string(), value));
                if let Some(o) = self.open_keys.get_mut(&h_us_key) {
                    o.has_hklm = true;
                }
                wrote = true;
            }
        }
        if wrote || (dw_flags & (SHREGSET_HKCU | SHREGSET_HKLM)) != 0 {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_PARAMETER
        }
    }

    /// `shlwapi!SHRegSetUSValueW`.
    pub fn sh_reg_set_us_value_w(
        &mut self,
        psz_sub_key: &str,
        psz_value: &str,
        value: RegValue,
        dw_flags: u32,
    ) -> u32 {
        let flags = if dw_flags == 0 {
            SHREGSET_DEFAULT
        } else {
            dw_flags
        };
        let handle = match self.sh_reg_create_us_key_w(psz_sub_key, 0x20006, None, flags) {
            Ok(h) => h,
            Err(e) => return e,
        };
        let res = self.sh_reg_write_us_value_w(handle, psz_value, value, flags);
        let _ = self.sh_reg_close_us_key(handle);
        res
    }

    /// `shlwapi!SHRegGetBoolUSValueW`: authentic Win32 boolean interpretation across
    /// `REG_DWORD`, `REG_BINARY`, and `REG_SZ` (`"YES"/"TRUE"/"1"` vs `"NO"/"FALSE"/"0"`).
    pub fn sh_reg_get_bool_us_value_w(
        &mut self,
        psz_sub_key: &str,
        psz_value: &str,
        f_ignore_hkcu: bool,
        f_default: bool,
    ) -> bool {
        let Ok(val) = self.sh_reg_get_us_value_w(psz_sub_key, psz_value, f_ignore_hkcu, None) else {
            return f_default;
        };
        match val {
            RegValue::Dword(v) => v != 0,
            RegValue::Qword(v) => v != 0,
            RegValue::Binary(b) => b.first().copied().unwrap_or(0) != 0,
            RegValue::Sz(s) | RegValue::ExpandSz(s) => {
                let t = s.trim();
                if t.eq_ignore_ascii_case("yes")
                    || t.eq_ignore_ascii_case("true")
                    || t == "1"
                {
                    true
                } else if t.eq_ignore_ascii_case("no")
                    || t.eq_ignore_ascii_case("false")
                    || t == "0"
                {
                    false
                } else {
                    f_default
                }
            }
            RegValue::MultiSz(_) => f_default,
        }
    }

    /// `shlwapi!SHRegDeleteUSValueW`.
    pub fn sh_reg_delete_us_value_w(
        &mut self,
        h_us_key: u32,
        psz_value: &str,
        del_flags: u32,
    ) -> u32 {
        let Some(open) = self.open_keys.get(&h_us_key).cloned() else {
            return ERROR_INVALID_HANDLE;
        };
        let key = psz_value.to_ascii_lowercase();
        let mut deleted = false;
        if del_flags == SHREGDEL_DEFAULT || (del_flags & SHREGDEL_HKCU) != 0 {
            if let Some(node) = self.hkcu.get_mut(&open.subkey_path) {
                if node.values.remove(&key).is_some() {
                    deleted = true;
                }
            }
        }
        if (del_flags & SHREGDEL_HKLM) != 0 {
            if let Some(node) = self.hklm.get_mut(&open.subkey_path) {
                if node.values.remove(&key).is_some() {
                    deleted = true;
                }
            }
        }
        if deleted {
            ERROR_SUCCESS
        } else {
            ERROR_FILE_NOT_FOUND
        }
    }

    /// `shlwapi!SHRegEnumUSValueW`.
    pub fn sh_reg_enum_us_value_w(
        &self,
        h_us_key: u32,
        dw_index: usize,
        enum_flags: u32,
    ) -> Result<(String, RegValue), u32> {
        let Some(open) = self.open_keys.get(&h_us_key) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        let mut merged: BTreeMap<String, (String, RegValue)> = BTreeMap::new();
        let use_hklm = enum_flags == SHREGENUM_HKLM || enum_flags == SHREGENUM_BOTH;
        let use_hkcu = enum_flags == SHREGENUM_DEFAULT
            || enum_flags == SHREGENUM_HKCU
            || enum_flags == SHREGENUM_BOTH;
        if use_hklm {
            if let Some(node) = self.hklm.get(&open.subkey_path) {
                for (k, v) in &node.values {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
        if use_hkcu {
            if let Some(node) = self.hkcu.get(&open.subkey_path) {
                for (k, v) in &node.values {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
        if enum_flags == SHREGENUM_DEFAULT && merged.is_empty() {
            if let Some(node) = self.hklm.get(&open.subkey_path) {
                for (k, v) in &node.values {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
        merged
            .into_values()
            .nth(dw_index)
            .ok_or(ERROR_NO_MORE_ITEMS)
    }

    /// `shlwapi!SHRegCloseUSKey`.
    pub fn sh_reg_close_us_key(&mut self, h_us_key: u32) -> u32 {
        if self.open_keys.remove(&h_us_key).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    /// `shlwapi!SHOpenRegStream2W(HKEY hkey, LPCWSTR pszSubkey, LPCWSTR pszValue, DWORD grfMode)`.
    pub fn sh_open_reg_stream2_w(
        &self,
        hive: u32,
        psz_subkey: &str,
        psz_value: &str,
        grf_mode: u32,
    ) -> Result<RegStream, u32> {
        let existing = self.get_hive_value(hive, psz_subkey, psz_value);
        let is_write = (grf_mode & (STGM_WRITE | STGM_READWRITE)) != 0;
        let data = match existing {
            Some(v) => v.to_bytes(),
            None if is_write => Vec::new(),
            None => return Err(HRESULT_ERROR_FILE_NOT_FOUND),
        };
        Ok(RegStream {
            hive,
            subkey: psz_subkey.to_string(),
            value_name: psz_value.to_string(),
            mode: grf_mode,
            data,
            cursor: 0,
            dirty: false,
        })
    }

    /// Commits a modified `RegStream` back to the registry as `REG_BINARY`.
    pub fn commit_reg_stream(&mut self, stream: &mut RegStream) -> u32 {
        if stream.dirty {
            self.set_hive_value(
                stream.hive,
                &stream.subkey,
                &stream.value_name,
                RegValue::Binary(stream.data.clone()),
            );
            stream.dirty = false;
        }
        S_OK
    }
}

// ============================================================================
// shlwapi.dll Named String, Formatting, and Path APIs
// ============================================================================

pub const STIF_DEFAULT: u32 = 0x0000_0000;
pub const STIF_SUPPORT_HEX: u32 = 0x0000_0001;

/// `shlwapi!SHStrDupW`: returns a NUL-terminated UTF-16 copy.
pub fn sh_str_dup_w(psz: &str) -> Result<Vec<u16>, u32> {
    let mut out: Vec<u16> = psz.encode_utf16().collect();
    out.push(0);
    Ok(out)
}

/// `shlwapi!SHStrDupA`: returns a NUL-terminated ANSI byte copy.
pub fn sh_str_dup_a(psz: &[u8]) -> Result<Vec<u8>, u32> {
    let end = psz.iter().position(|&b| b == 0).unwrap_or(psz.len());
    let mut out = psz[..end].to_vec();
    out.push(0);
    Ok(out)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FormatArg<'a> {
    Int(i64),
    Uint(u64),
    Str(&'a str),
    Char(char),
    Ptr(u64),
}

/// `shlwapi!wnsprintfW`: Win32 bounded printf supporting `%s`, `%d`, `%i`, `%u`,
/// `%x`, `%X`, `%p`, `%c`, `%%`, width, `-` left-align, `0` zero-pad, `.N` precision,
/// and `l`/`h`/`I64` length prefixes, truncated to `cch_dest - 1` characters.
pub fn wnsprintf_w(cch_dest: usize, fmt: &str, args: &[FormatArg<'_>]) -> String {
    if cch_dest <= 1 {
        return String::new();
    }
    let limit = cch_dest - 1;
    let mut out = String::new();
    let chars: Vec<char> = fmt.chars().collect();
    let mut i = 0;
    let mut arg_idx = 0;

    while i < chars.len() && out.chars().count() < limit {
        if chars[i] != '%' {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= chars.len() {
            break;
        }
        if chars[i] == '%' {
            out.push('%');
            i += 1;
            continue;
        }

        // Parse flags
        let mut left_align = false;
        let mut zero_pad = false;
        while i < chars.len() {
            match chars[i] {
                '-' => left_align = true,
                '0' => zero_pad = true,
                '+' | ' ' | '#' => {}
                _ => break,
            }
            i += 1;
        }

        // Parse width
        let mut width: usize = 0;
        while i < chars.len() && chars[i].is_ascii_digit() {
            width = width
                .saturating_mul(10)
                .saturating_add((chars[i] as u8 - b'0') as usize);
            i += 1;
        }

        // Parse optional precision
        let mut precision: Option<usize> = None;
        if i < chars.len() && chars[i] == '.' {
            i += 1;
            let mut p = 0usize;
            while i < chars.len() && chars[i].is_ascii_digit() {
                p = p
                    .saturating_mul(10)
                    .saturating_add((chars[i] as u8 - b'0') as usize);
                i += 1;
            }
            precision = Some(p);
        }

        // Skip length modifiers (l, h, I64, I32)
        if i < chars.len() && (chars[i] == 'l' || chars[i] == 'h') {
            i += 1;
            if i < chars.len() && chars[i] == 'l' {
                i += 1;
            }
        } else if i + 2 < chars.len()
            && chars[i] == 'I'
            && ((chars[i + 1] == '6' && chars[i + 2] == '4')
                || (chars[i + 1] == '3' && chars[i + 2] == '2'))
        {
            i += 3;
        }

        if i >= chars.len() {
            break;
        }
        let spec = chars[i];
        i += 1;

        let arg = args.get(arg_idx);
        arg_idx += 1;

        let formatted = match spec {
            's' | 'S' => {
                let raw = match arg {
                    Some(FormatArg::Str(s)) => (*s).to_string(),
                    _ => String::new(),
                };
                if let Some(p) = precision {
                    raw.chars().take(p).collect()
                } else {
                    raw
                }
            }
            'd' | 'i' => {
                let v = match arg {
                    Some(FormatArg::Int(n)) => *n,
                    Some(FormatArg::Uint(u)) => *u as i64,
                    _ => 0,
                };
                format!("{}", v)
            }
            'u' => {
                let v = match arg {
                    Some(FormatArg::Uint(u)) => *u,
                    Some(FormatArg::Int(n)) => *n as u64,
                    _ => 0,
                };
                format!("{}", v)
            }
            'x' => {
                let v = match arg {
                    Some(FormatArg::Uint(u)) => *u,
                    Some(FormatArg::Int(n)) => *n as u64,
                    Some(FormatArg::Ptr(p)) => *p,
                    _ => 0,
                };
                format!("{:x}", v)
            }
            'X' => {
                let v = match arg {
                    Some(FormatArg::Uint(u)) => *u,
                    Some(FormatArg::Int(n)) => *n as u64,
                    Some(FormatArg::Ptr(p)) => *p,
                    _ => 0,
                };
                format!("{:X}", v)
            }
            'p' => {
                let v = match arg {
                    Some(FormatArg::Ptr(p)) => *p,
                    Some(FormatArg::Uint(u)) => *u,
                    _ => 0,
                };
                format!("{:08X}", v)
            }
            'c' | 'C' => match arg {
                Some(FormatArg::Char(c)) => c.to_string(),
                Some(FormatArg::Int(n)) => char::from_u32(*n as u32).unwrap_or(' ').to_string(),
                _ => " ".to_string(),
            },
            _ => spec.to_string(),
        };

        let char_len = formatted.chars().count();
        let padded = if width > char_len {
            let pad_count = width - char_len;
            let pad_ch = if zero_pad && !left_align && matches!(spec, 'd' | 'i' | 'u' | 'x' | 'X')
            {
                '0'
            } else {
                ' '
            };
            if left_align {
                let mut s = formatted;
                for _ in 0..pad_count {
                    s.push(' ');
                }
                s
            } else if pad_ch == '0' && formatted.starts_with('-') {
                let mut s = String::with_capacity(width);
                s.push('-');
                for _ in 0..pad_count {
                    s.push('0');
                }
                s.push_str(&formatted[1..]);
                s
            } else {
                let mut s = String::with_capacity(width);
                for _ in 0..pad_count {
                    s.push(pad_ch);
                }
                s.push_str(&formatted);
                s
            }
        } else {
            formatted
        };

        for ch in padded.chars() {
            if out.chars().count() >= limit {
                break;
            }
            out.push(ch);
        }
    }
    out
}

/// `shlwapi!PathRemoveArgsW`: removes arguments from a command path, respecting quotes.
pub fn path_remove_args_w(path: &str) -> String {
    let trimmed = path.trim_start();
    if trimmed.starts_with('"') {
        if let Some(close) = trimmed[1..].find('"') {
            return trimmed[..close + 2].to_string();
        }
        return trimmed.to_string();
    }
    match trimmed.find(|c: char| c == ' ' || c == '\t') {
        Some(idx) => trimmed[..idx].to_string(),
        None => trimmed.to_string(),
    }
}

/// `shlwapi!PathRemoveBlanksW`: strips leading and trailing spaces.
pub fn path_remove_blanks_w(path: &str) -> String {
    path.trim_matches(' ').to_string()
}

/// `shlwapi!PathUnquoteSpacesW`: strips matching outer double-quotes only when both exist.
pub fn path_unquote_spaces_w(path: &str) -> String {
    if path.len() >= 2 && path.starts_with('"') && path.ends_with('"') {
        path[1..path.len() - 1].to_string()
    } else {
        path.to_string()
    }
}

/// `shlwapi!PathQuoteSpacesW`: wraps in double-quotes if spaces are present and unquoted.
pub fn path_quote_spaces_w(path: &str) -> String {
    if path.contains(' ') && !(path.starts_with('"') && path.ends_with('"')) {
        format!("\"{}\"", path)
    } else {
        path.to_string()
    }
}

/// `shlwapi!PathGetDriveNumberW`: returns `0..=25` for `A:`..`Z:`, or `-1`.
pub fn path_get_drive_number_w(path: &str) -> i32 {
    let b = path.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        (b[0].to_ascii_uppercase() - b'A') as i32
    } else {
        -1
    }
}

/// `shlwapi!PathBuildRootW`: builds `"A:\\"`..`"Z:\\"` for `0..=25`.
pub fn path_build_root_w(drive_num: i32) -> Option<String> {
    if (0..26).contains(&drive_num) {
        let letter = (b'A' + drive_num as u8) as char;
        Some(format!("{}:\\", letter))
    } else {
        None
    }
}

/// `shlwapi!PathIsUNCW`.
pub fn path_is_unc_w(path: &str) -> bool {
    path.starts_with("\\\\") && !path.starts_with("\\\\?\\") || path.starts_with("\\\\?\\UNC\\")
}

/// `shlwapi!PathIsURLW`.
pub fn path_is_url_w(path: &str) -> bool {
    let Some(colon) = path.find(':') else {
        return false;
    };
    if colon < 2 {
        return false;
    }
    let scheme = &path[..colon];
    scheme
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.')
}

/// `shlwapi!PathIsNetworkPathW`: returns true for UNC paths or mapped remote drives.
pub fn path_is_network_path_w(path: &str, remote_drives: &[u8]) -> bool {
    if path_is_unc_w(path) {
        return true;
    }
    let drv = path_get_drive_number_w(path);
    if drv >= 0 {
        return remote_drives.contains(&(drv as u8));
    }
    false
}

/// `shlwapi!PathAddBackslashW`.
pub fn path_add_backslash_w(path: &str) -> String {
    if path.is_empty() || path.ends_with('\\') {
        path.to_string()
    } else {
        format!("{}\\", path)
    }
}

/// `shlwapi!PathRemoveBackslashW` (preserves root backslash like `"C:\\"`).
pub fn path_remove_backslash_w(path: &str) -> String {
    if path.len() > 3 && path.ends_with('\\') {
        path[..path.len() - 1].to_string()
    } else {
        path.to_string()
    }
}

/// `shlwapi!PathStripToRootW`.
pub fn path_strip_to_root_w(path: &str) -> Option<String> {
    let drv = path_get_drive_number_w(path);
    if drv >= 0 {
        return path_build_root_w(drv);
    }
    if path.starts_with("\\\\") {
        let rest = &path[2..];
        let mut parts = rest.split('\\');
        let server = parts.next()?;
        let share = parts.next()?;
        if !server.is_empty() && !share.is_empty() {
            return Some(format!("\\\\{}\\{}", server, share));
        }
    }
    None
}

/// `shlwapi!PathSkipRootW`.
pub fn path_skip_root_w(path: &str) -> Option<&str> {
    let b = path.as_bytes();
    if b.len() >= 3 && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') {
        return Some(&path[3..]);
    }
    if path.starts_with("\\\\") {
        let rest = &path[2..];
        let s1 = rest.find('\\')?;
        let after_server = &rest[s1 + 1..];
        if let Some(s2) = after_server.find('\\') {
            return Some(&after_server[s2 + 1..]);
        }
        return Some("");
    }
    None
}

/// `shlwapi!PathRemoveExtensionW`.
pub fn path_remove_extension_w(path: &str) -> String {
    let last_sep = path.rfind(['\\', '/']).map(|i| i + 1).unwrap_or(0);
    if let Some(dot) = path[last_sep..].rfind('.') {
        path[..last_sep + dot].to_string()
    } else {
        path.to_string()
    }
}

/// `shlwapi!PathRenameExtensionW`.
pub fn path_rename_extension_w(path: &str, new_ext: &str) -> String {
    let stem = path_remove_extension_w(path);
    format!("{}{}", stem, new_ext)
}

/// `shlwapi!PathCommonPrefixW`.
pub fn path_common_prefix_w(a: &str, b: &str) -> String {
    let pa: Vec<&str> = a.split('\\').filter(|s| !s.is_empty()).collect();
    let pb: Vec<&str> = b.split('\\').filter(|s| !s.is_empty()).collect();
    let mut common = Vec::new();
    for (sa, sb) in pa.iter().zip(pb.iter()) {
        if sa.eq_ignore_ascii_case(sb) {
            common.push(*sa);
        } else {
            break;
        }
    }
    if common.is_empty() {
        String::new()
    } else if common.len() == 1 && common[0].ends_with(':') {
        format!("{}\\", common[0])
    } else {
        common.join("\\")
    }
}

/// `shlwapi!PathCompactPathExW`: compacts path to at most `cch_max - 1` characters using `"..."`.
pub fn path_compact_path_ex_w(path: &str, cch_max: usize) -> String {
    if cch_max <= 1 {
        return String::new();
    }
    let max_len = cch_max - 1;
    if path.chars().count() <= max_len {
        return path.to_string();
    }
    if max_len <= 3 {
        return ".".repeat(max_len);
    }
    let file_part = path.rsplit('\\').next().unwrap_or(path);
    let file_len = file_part.chars().count();
    if file_len + 4 <= max_len {
        let prefix_budget = max_len - file_len - 4; // "...\"
        let prefix: String = path.chars().take(prefix_budget).collect();
        format!("{}...\\{}", prefix, file_part)
    } else {
        let keep = max_len - 3;
        let head: String = path.chars().take(keep).collect();
        format!("{}...", head)
    }
}

/// `shlwapi!StrChrW`.
pub fn str_chr_w(haystack: &str, ch: char) -> Option<usize> {
    haystack.find(ch)
}

/// `shlwapi!StrChrA`.
pub fn str_chr_a(haystack: &[u8], ch: u8) -> Option<usize> {
    haystack.iter().position(|&b| b == ch)
}

/// `shlwapi!StrChrIW`.
pub fn str_chr_iw(haystack: &str, ch: char) -> Option<usize> {
    let target = ch.to_ascii_lowercase();
    haystack
        .char_indices()
        .find(|&(_, c)| c.to_ascii_lowercase() == target)
        .map(|(i, _)| i)
}

/// `shlwapi!StrRChrW`.
pub fn str_rchr_w(haystack: &str, ch: char) -> Option<usize> {
    haystack.rfind(ch)
}

/// `shlwapi!StrStrW`.
pub fn str_str_w(haystack: &str, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    haystack.find(needle)
}

/// `shlwapi!StrStrIW`: case-insensitive substring search.
pub fn str_str_iw(haystack: &str, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    let h_lower = haystack.to_ascii_lowercase();
    let n_lower = needle.to_ascii_lowercase();
    h_lower.find(&n_lower)
}

/// `shlwapi!StrCmpNW`.
pub fn str_cmp_nw(a: &str, b: &str, n: usize) -> i32 {
    let mut ia = a.chars().take(n);
    let mut ib = b.chars().take(n);
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) => {
                if ca != cb {
                    return (ca as i32) - (cb as i32);
                }
            }
            (Some(ca), None) => return ca as i32,
            (None, Some(cb)) => return -(cb as i32),
            (None, None) => return 0,
        }
    }
}

/// `shlwapi!StrCmpNIW`: case-insensitive bounded compare.
pub fn str_cmp_niw(a: &str, b: &str, n: usize) -> i32 {
    let mut ia = a.chars().take(n);
    let mut ib = b.chars().take(n);
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) => {
                let la = ca.to_ascii_lowercase();
                let lb = cb.to_ascii_lowercase();
                if la != lb {
                    return (la as i32) - (lb as i32);
                }
            }
            (Some(ca), None) => return ca.to_ascii_lowercase() as i32,
            (None, Some(cb)) => return -(cb.to_ascii_lowercase() as i32),
            (None, None) => return 0,
        }
    }
}

/// `shlwapi!StrCmpNIA`.
pub fn str_cmp_nia(a: &[u8], b: &[u8], n: usize) -> i32 {
    let mut ia = a.iter().copied().take_while(|&c| c != 0).take(n);
    let mut ib = b.iter().copied().take_while(|&c| c != 0).take(n);
    loop {
        match (ia.next(), ib.next()) {
            (Some(ca), Some(cb)) => {
                let la = ca.to_ascii_lowercase();
                let lb = cb.to_ascii_lowercase();
                if la != lb {
                    return (la as i32) - (lb as i32);
                }
            }
            (Some(ca), None) => return ca.to_ascii_lowercase() as i32,
            (None, Some(cb)) => return -(cb.to_ascii_lowercase() as i32),
            (None, None) => return 0,
        }
    }
}

/// `shlwapi!StrCatBuffW`: appends `src` to `dst` respecting `cch_dest_buff_size` (including NUL).
pub fn str_cat_buff_w(dst: &str, src: &str, cch_dest_buff_size: usize) -> String {
    if cch_dest_buff_size == 0 {
        return dst.to_string();
    }
    let max_chars = cch_dest_buff_size - 1;
    let dst_len = dst.chars().count();
    if dst_len >= max_chars {
        return dst.chars().take(max_chars).collect();
    }
    let mut out = dst.to_string();
    for ch in src.chars().take(max_chars - dst_len) {
        out.push(ch);
    }
    out
}

/// `shlwapi!StrCpyNW`.
pub fn str_cpy_nw(src: &str, cch_max: usize) -> String {
    if cch_max <= 1 {
        return String::new();
    }
    src.chars().take(cch_max - 1).collect()
}

/// `shlwapi!StrTrimW`.
pub fn str_trim_w(s: &str, trim_chars: &str) -> (String, bool) {
    let trimmed = s.trim_matches(|c| trim_chars.contains(c));
    let changed = trimmed.len() != s.len();
    (trimmed.to_string(), changed)
}

/// `shlwapi!StrPBrkW`.
pub fn str_pbrk_w(s: &str, accept: &str) -> Option<usize> {
    s.char_indices()
        .find(|&(_, c)| accept.contains(c))
        .map(|(i, _)| i)
}

/// `shlwapi!StrToIntW`.
pub fn str_to_int_w(s: &str) -> i32 {
    str_to_int_ex_w(s, STIF_DEFAULT).unwrap_or(0)
}

/// `shlwapi!StrToIntA`.
pub fn str_to_int_a(s: &[u8]) -> i32 {
    let end = s.iter().position(|&b| b == 0).unwrap_or(s.len());
    str_to_int_w(&String::from_utf8_lossy(&s[..end]))
}

/// `shlwapi!StrToIntExW`: decimal and optional `0x`/`0X` hex parsing (`STIF_SUPPORT_HEX`).
pub fn str_to_int_ex_w(s: &str, flags: u32) -> Option<i32> {
    str_to_int64_ex_w(s, flags).map(|v| v as i32)
}

/// `shlwapi!StrToInt64ExW`.
pub fn str_to_int64_ex_w(s: &str, flags: u32) -> Option<i64> {
    let trimmed = s.trim_start_matches(|c: char| c == ' ' || c == '\t' || c == '\r' || c == '\n');
    if trimmed.is_empty() {
        return None;
    }
    let (neg, rest) = if let Some(r) = trimmed.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = trimmed.strip_prefix('+') {
        (false, r)
    } else {
        (false, trimmed)
    };
    if (flags & STIF_SUPPORT_HEX) != 0 {
        if let Some(hex) = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")) {
            let digits: String = hex.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
            if digits.is_empty() {
                return None;
            }
            let val = u64::from_str_radix(&digits, 16).ok()? as i64;
            return Some(if neg { val.wrapping_neg() } else { val });
        }
    }
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let val = digits.parse::<i64>().ok()?;
    Some(if neg { val.wrapping_neg() } else { val })
}

// ============================================================================
// Ordinal Dispatch Tables (shell32.dll and shlwapi.dll)
// ============================================================================

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrdinalExportMeta {
    pub ordinal: u16,
    pub name: &'static str,
    pub dll: &'static str,
}

pub const SHELL32_ORDINALS: &[OrdinalExportMeta] = &[
    OrdinalExportMeta { ordinal: 2, name: "SHChangeNotifyRegister", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 4, name: "SHChangeNotifyDeregister", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 16, name: "ILFindLastID", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 17, name: "ILRemoveLastID", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 18, name: "ILClone", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 19, name: "ILCloneFirst", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 21, name: "ILIsEqual", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 25, name: "ILCombine", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 43, name: "PathIsExe", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 47, name: "PathMakeUniqueName", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 59, name: "RestartDialog", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 61, name: "RunFileDlg", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 62, name: "PickIconDlg", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 64, name: "DriveType", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 66, name: "IsNetDrive", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 75, name: "PathYetAnotherMakeUniqueName", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 100, name: "SHRestricted", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 152, name: "ILGetSize", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 153, name: "ILGetNext", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 155, name: "ILFree", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 157, name: "ILCreateFromPath", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 162, name: "SHSimpleIDListFromPath", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 165, name: "SHCreateDirectory", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 195, name: "SHFree", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 196, name: "SHAlloc", dll: "shell32.dll" },
    OrdinalExportMeta { ordinal: 680, name: "IsUserAnAdmin", dll: "shell32.dll" },
];

pub const SHLWAPI_ORDINALS: &[OrdinalExportMeta] = &[
    OrdinalExportMeta { ordinal: 8, name: "SHAllocShared", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 9, name: "SHLockShared", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 10, name: "SHUnlockShared", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 11, name: "SHFreeShared", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 16, name: "SHMapHandle", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 23, name: "SHAnsiToUnicode", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 24, name: "SHUnicodeToAnsi", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 151, name: "StrCmpCA", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 152, name: "StrCmpCW", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 153, name: "StrCmpICA", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 154, name: "StrCmpICW", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 155, name: "StrCmpNCA", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 156, name: "StrCmpNCW", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 157, name: "StrCmpNICA", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 158, name: "StrCmpNICW", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 276, name: "WhichPlatform", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 280, name: "SHRegGetIntW", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 346, name: "SHStrDupW", dll: "shlwapi.dll" },
    OrdinalExportMeta { ordinal: 437, name: "IsOS", dll: "shlwapi.dll" },
];

pub fn lookup_shell32_ordinal(ordinal: u16) -> Option<OrdinalExportMeta> {
    SHELL32_ORDINALS.iter().copied().find(|m| m.ordinal == ordinal)
}

pub fn lookup_shlwapi_ordinal(ordinal: u16) -> Option<OrdinalExportMeta> {
    SHLWAPI_ORDINALS.iter().copied().find(|m| m.ordinal == ordinal)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OrdinalArg {
    U32(u32),
    Str(String),
    Bytes(Vec<u8>),
    Pidl(ItemIdList),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OrdinalReturn {
    U32(u32),
    Bool(bool),
    Str(String),
    Bytes(Vec<u8>),
    Pidl(ItemIdList),
    Void,
}

// ============================================================================
// Unified Shell32 + Shlwapi Runtime Host
// ============================================================================

#[derive(Clone, Debug)]
pub struct Shell32ShlwapiHost {
    pub system_drive: String,
    pub username: String,
    pub is_admin: bool,
    pub about_config: ShellAboutConfig,
    pub os_profile: OsVersionProfile,
    pub drag_drop: DragDropManager,
    pub tray_icons: TrayIconManager,
    pub allocator: ShellAllocator,
    pub shared_mem: ShSharedMemoryTable,
    pub reg_us: ShRegUsStore,
    /// Virtual filesystem entries (lowercased normalized path -> is_directory).
    pub vfs: BTreeMap<String, bool>,
    /// Drive types indexed by 0..26 ('A'..='Z').
    pub drive_types: [u32; 26],
    /// Policy restrictions checked by `shell32!#100 SHRestricted`.
    pub restrictions: BTreeMap<u32, u32>,
    /// Recent documents MRU list (most recent first).
    pub recent_docs: Vec<String>,
    pub recent_docs_max: usize,
    /// Run dialog MRU list.
    pub run_mru: Vec<String>,
    pub active_about_dialog: Option<ShellAboutDialog>,
    pub active_run_dialog: Option<RunFileDlgState>,
}

impl Default for Shell32ShlwapiHost {
    fn default() -> Self {
        Self::new("C:", "User")
    }
}

impl Shell32ShlwapiHost {
    pub fn new(system_drive: &str, username: &str) -> Self {
        let mut drive_types = [DRIVE_NO_ROOT_DIR; 26];
        drive_types[2] = DRIVE_FIXED; // C:
        drive_types[3] = DRIVE_CDROM; // D:
        let mut host = Self {
            system_drive: system_drive.to_ascii_uppercase(),
            username: username.to_string(),
            is_admin: true,
            about_config: ShellAboutConfig {
                registered_owner: username.to_string(),
                ..ShellAboutConfig::default()
            },
            os_profile: OsVersionProfile::winxp_pro_sp3(),
            drag_drop: DragDropManager::new(),
            tray_icons: TrayIconManager::new(),
            allocator: ShellAllocator::new(),
            shared_mem: ShSharedMemoryTable::new(),
            reg_us: ShRegUsStore::new(),
            vfs: BTreeMap::new(),
            drive_types,
            restrictions: BTreeMap::new(),
            recent_docs: Vec::new(),
            recent_docs_max: 15,
            run_mru: Vec::new(),
            active_about_dialog: None,
            active_run_dialog: None,
        };
        // Seed standard Windows directories in VFS
        for csidl in [
            CSIDL_DESKTOPDIRECTORY,
            CSIDL_WINDOWS,
            CSIDL_SYSTEM,
            CSIDL_PROGRAM_FILES,
            CSIDL_PERSONAL,
            CSIDL_APPDATA,
            CSIDL_LOCAL_APPDATA,
            CSIDL_RECENT,
            CSIDL_STARTMENU,
            CSIDL_PROGRAMS,
        ] {
            let _ = host.sh_get_special_folder_path_w(0, csidl, true);
        }
        host
    }

    pub fn add_vfs_file(&mut self, path: &str) {
        self.vfs.insert(norm_vfs_path(path), false);
    }

    pub fn add_vfs_dir(&mut self, path: &str) {
        self.vfs.insert(norm_vfs_path(path), true);
    }

    /// `shlwapi!PathFileExistsW`.
    pub fn path_file_exists_w(&self, path: &str) -> bool {
        self.vfs.contains_key(&norm_vfs_path(path))
    }

    /// `shlwapi!PathFileExistsA`.
    pub fn path_file_exists_a(&self, path: &[u8]) -> bool {
        let end = path.iter().position(|&b| b == 0).unwrap_or(path.len());
        self.path_file_exists_w(&String::from_utf8_lossy(&path[..end]))
    }

    /// `shlwapi!PathIsDirectoryW`.
    pub fn path_is_directory_w(&self, path: &str) -> bool {
        self.vfs.get(&norm_vfs_path(path)).copied().unwrap_or(false)
    }

    /// `shell32!ShellAboutW`.
    pub fn shell_about_w(
        &mut self,
        hwnd: u32,
        sz_app: &str,
        sz_other_stuff: Option<&str>,
        h_icon: u32,
    ) -> i32 {
        let dlg = ShellAboutDialog::create(
            hwnd,
            sz_app,
            sz_other_stuff,
            h_icon,
            &self.about_config,
            0x6000_0000,
        );
        self.active_about_dialog = Some(dlg);
        1
    }

    /// `shell32!ShellAboutA`.
    pub fn shell_about_a(
        &mut self,
        hwnd: u32,
        sz_app: &[u8],
        sz_other_stuff: Option<&[u8]>,
        h_icon: u32,
    ) -> i32 {
        let app = String::from_utf8_lossy(sz_app);
        let other = sz_other_stuff.map(|b| String::from_utf8_lossy(b).into_owned());
        self.shell_about_w(hwnd, &app, other.as_deref(), h_icon)
    }

    /// `shell32!SHGetSpecialFolderPathW`.
    pub fn sh_get_special_folder_path_w(
        &mut self,
        _hwnd: u32,
        csidl: u32,
        f_create: bool,
    ) -> Result<String, u32> {
        let create = f_create || (csidl & CSIDL_FLAG_CREATE) != 0;
        let id = csidl & !CSIDL_FLAG_MASK;
        let drv = &self.system_drive;
        let profile = format!("{}\\Documents and Settings\\{}", drv, self.username);
        let all_users = format!("{}\\Documents and Settings\\All Users", drv);
        let path = match id {
            CSIDL_DESKTOP | CSIDL_DESKTOPDIRECTORY => format!("{}\\Desktop", profile),
            CSIDL_PROGRAMS => format!("{}\\Start Menu\\Programs", profile),
            CSIDL_PERSONAL => format!("{}\\My Documents", profile),
            CSIDL_FAVORITES => format!("{}\\Favorites", profile),
            CSIDL_STARTUP => format!("{}\\Start Menu\\Programs\\Startup", profile),
            CSIDL_RECENT => format!("{}\\Recent", profile),
            CSIDL_SENDTO => format!("{}\\SendTo", profile),
            CSIDL_STARTMENU => format!("{}\\Start Menu", profile),
            CSIDL_MYMUSIC => format!("{}\\My Documents\\My Music", profile),
            CSIDL_MYPICTURES => format!("{}\\My Documents\\My Pictures", profile),
            CSIDL_MYVIDEO => format!("{}\\My Documents\\My Videos", profile),
            CSIDL_FONTS => format!("{}\\WINDOWS\\Fonts", drv),
            CSIDL_TEMPLATES => format!("{}\\Templates", profile),
            CSIDL_COMMON_STARTMENU => format!("{}\\Start Menu", all_users),
            CSIDL_COMMON_PROGRAMS => format!("{}\\Start Menu\\Programs", all_users),
            CSIDL_COMMON_STARTUP => format!("{}\\Start Menu\\Programs\\Startup", all_users),
            CSIDL_COMMON_DESKTOPDIRECTORY => format!("{}\\Desktop", all_users),
            CSIDL_APPDATA => format!("{}\\Application Data", profile),
            CSIDL_LOCAL_APPDATA => format!("{}\\Local Settings\\Application Data", profile),
            CSIDL_INTERNET_CACHE => {
                format!("{}\\Local Settings\\Temporary Internet Files", profile)
            }
            CSIDL_COOKIES => format!("{}\\Cookies", profile),
            CSIDL_HISTORY => format!("{}\\Local Settings\\History", profile),
            CSIDL_COMMON_APPDATA => format!("{}\\Application Data", all_users),
            CSIDL_WINDOWS => format!("{}\\WINDOWS", drv),
            CSIDL_SYSTEM => format!("{}\\WINDOWS\\system32", drv),
            CSIDL_SYSTEMX86 => format!("{}\\WINDOWS\\SysWOW64", drv),
            CSIDL_PROGRAM_FILES => format!("{}\\Program Files", drv),
            CSIDL_PROGRAM_FILESX86 => format!("{}\\Program Files (x86)", drv),
            CSIDL_PROGRAM_FILES_COMMON => format!("{}\\Program Files\\Common Files", drv),
            CSIDL_PROFILE => profile,
            CSIDL_COMMON_TEMPLATES => format!("{}\\Templates", all_users),
            CSIDL_COMMON_DOCUMENTS => format!("{}\\Documents", all_users),
            CSIDL_ADMINTOOLS => {
                format!("{}\\Start Menu\\Programs\\Administrative Tools", profile)
            }
            _ => return Err(E_INVALIDARG),
        };
        if create {
            self.add_vfs_dir(&path);
        }
        Ok(path)
    }

    /// `shell32!SHAddToRecentDocs`.
    pub fn sh_add_to_recent_docs(&mut self, u_flags: u32, input: Option<RecentDocInput>) {
        let Some(item) = input else {
            self.recent_docs.clear();
            return;
        };
        let path_opt = match (u_flags, item) {
            (SHARD_PIDL, RecentDocInput::Pidl(pidl)) => pidl.to_path_w(),
            (SHARD_PATHA, RecentDocInput::PathA(bytes)) => {
                let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
                Some(String::from_utf8_lossy(&bytes[..end]).into_owned())
            }
            (SHARD_PATHW | SHARD_APPIDINFO | SHARD_LINK, RecentDocInput::PathW(s)) => Some(s),
            (_, RecentDocInput::PathW(s)) => Some(s),
            (_, RecentDocInput::Pidl(p)) => p.to_path_w(),
            (_, RecentDocInput::PathA(b)) => Some(String::from_utf8_lossy(&b).into_owned()),
        };
        let Some(path) = path_opt else {
            return;
        };
        if path.is_empty() {
            return;
        }
        self.recent_docs
            .retain(|existing| !existing.eq_ignore_ascii_case(&path));
        self.recent_docs.insert(0, path.clone());
        if self.recent_docs.len() > self.recent_docs_max {
            self.recent_docs.truncate(self.recent_docs_max);
        }
        if let Ok(recent_dir) = self.sh_get_special_folder_path_w(0, CSIDL_RECENT, true) {
            let fname = path.rsplit('\\').next().unwrap_or(&path);
            self.add_vfs_file(&format!("{}\\{}.lnk", recent_dir, fname));
        }
    }

    /// `shell32!SHGetDesktopFolder`.
    pub fn sh_get_desktop_folder(&self) -> ShellFolderRef {
        ShellFolderRef {
            path: format!(
                "{}\\Documents and Settings\\{}\\Desktop",
                self.system_drive, self.username
            ),
            pidl: ItemIdList::desktop_root(),
        }
    }

    /// `shell32!SHParseDisplayName`.
    pub fn sh_parse_display_name(
        &self,
        psz_name: &str,
        sfgao_in: u32,
    ) -> Result<(ItemIdList, u32), u32> {
        let trimmed = psz_name.trim();
        if trimmed.is_empty() {
            return Err(E_INVALIDARG);
        }
        let pidl = ItemIdList::from_simple_path(trimmed);
        let norm = norm_vfs_path(trimmed);
        let is_dir = self.vfs.get(&norm).copied().unwrap_or(false);
        let mut attrs = SFGAO_FILESYSTEM
            | SFGAO_CANCOPY
            | SFGAO_CANMOVE
            | SFGAO_CANLINK
            | SFGAO_CANRENAME
            | SFGAO_CANDELETE
            | SFGAO_HASPROPSHEET;
        if is_dir {
            attrs |= SFGAO_FOLDER;
        }
        Ok((pidl, attrs & sfgao_in))
    }

    /// `shell32!SHBindToParent`: splits an absolute PIDL into `(parent_folder, last_child_pidl)`.
    pub fn sh_bind_to_parent(
        &self,
        pidl: &ItemIdList,
    ) -> Result<(ShellFolderRef, ItemIdList), u32> {
        if pidl.is_empty_root() {
            return Ok((self.sh_get_desktop_folder(), ItemIdList::desktop_root()));
        }
        let child = pidl.il_find_last_id();
        let mut parent_pidl = pidl.il_clone();
        parent_pidl.il_remove_last_id();
        let parent_path = parent_pidl
            .to_path_w()
            .unwrap_or_else(|| self.sh_get_desktop_folder().path);
        Ok((
            ShellFolderRef {
                path: parent_path,
                pidl: parent_pidl,
            },
            child,
        ))
    }

    /// `shell32!SHCreateItemFromParsingName`.
    pub fn sh_create_item_from_parsing_name(
        &self,
        psz_path: &str,
    ) -> Result<ShellItem, u32> {
        let trimmed = psz_path.trim();
        if trimmed.is_empty() {
            return Err(E_INVALIDARG);
        }
        let (pidl, attrs) = self.sh_parse_display_name(trimmed, u32::MAX)?;
        let display_name = trimmed
            .trim_end_matches('\\')
            .rsplit('\\')
            .next()
            .unwrap_or(trimmed)
            .to_string();
        Ok(ShellItem {
            pidl,
            parsing_name: trimmed.to_string(),
            display_name,
            attributes: attrs,
        })
    }

    /// `shell32!#64 DriveType(int iDrive)`.
    pub fn drive_type(&self, drive_index: i32) -> u32 {
        if (0..26).contains(&drive_index) {
            self.drive_types[drive_index as usize]
        } else {
            DRIVE_NO_ROOT_DIR
        }
    }

    /// `shell32!#75 PathYetAnotherMakeUniqueName`: generates a non-colliding filename in `dir`.
    pub fn path_yet_another_make_unique_name(&self, dir: &str, file_spec: &str) -> String {
        let base_dir = path_remove_backslash_w(dir);
        let candidate = format!("{}\\{}", base_dir, file_spec);
        if !self.path_file_exists_w(&candidate) {
            return candidate;
        }
        let (stem, ext) = match file_spec.rfind('.') {
            Some(dot) => (&file_spec[..dot], &file_spec[dot..]),
            None => (file_spec, ""),
        };
        for n in 2..=999 {
            let next = format!("{}\\{} ({}){}", base_dir, stem, n, ext);
            if !self.path_file_exists_w(&next) {
                return next;
            }
        }
        candidate
    }

    /// `shell32!#100 SHRestricted(RESTRICTIONS rest)`.
    pub fn sh_restricted(&self, rest: u32) -> u32 {
        self.restrictions.get(&rest).copied().unwrap_or(0)
    }

    /// `shell32!#680 IsUserAnAdmin`.
    pub fn is_user_an_admin(&self) -> bool {
        self.is_admin
    }

    /// Dispatches a `shell32.dll` call by ordinal number.
    pub fn dispatch_shell32_ordinal(
        &mut self,
        ordinal: u16,
        args: &[OrdinalArg],
    ) -> Result<OrdinalReturn, u32> {
        match ordinal {
            16 => {
                // ILFindLastID
                let Some(OrdinalArg::Pidl(p)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Pidl(p.il_find_last_id()))
            }
            17 => {
                // ILRemoveLastID
                let Some(OrdinalArg::Pidl(p)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                let mut cloned = p.il_clone();
                let removed = cloned.il_remove_last_id();
                Ok(OrdinalReturn::Bool(removed))
            }
            18 => {
                // ILClone
                let Some(OrdinalArg::Pidl(p)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Pidl(p.il_clone()))
            }
            19 => {
                // ILCloneFirst
                let Some(OrdinalArg::Pidl(p)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Pidl(p.il_clone_first()))
            }
            21 => {
                // ILIsEqual
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::Pidl(a)), Some(OrdinalArg::Pidl(b))) => {
                        Ok(OrdinalReturn::Bool(a.il_is_equal(b)))
                    }
                    _ => Err(E_INVALIDARG),
                }
            }
            25 => {
                // ILCombine
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::Pidl(a)), Some(OrdinalArg::Pidl(b))) => {
                        Ok(OrdinalReturn::Pidl(ItemIdList::il_combine(a, b)))
                    }
                    _ => Err(E_INVALIDARG),
                }
            }
            43 => {
                // PathIsExe
                let Some(OrdinalArg::Str(s)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                let lower = s.to_ascii_lowercase();
                let is_exe = lower.ends_with(".exe")
                    || lower.ends_with(".com")
                    || lower.ends_with(".bat")
                    || lower.ends_with(".cmd")
                    || lower.ends_with(".pif");
                Ok(OrdinalReturn::Bool(is_exe))
            }
            61 => {
                // RunFileDlg
                let parent = match args.first() {
                    Some(OrdinalArg::U32(h)) => *h,
                    _ => 0,
                };
                let working_dir = match args.get(1) {
                    Some(OrdinalArg::Str(s)) => Some(s.as_str()),
                    _ => None,
                };
                let title = match args.get(2) {
                    Some(OrdinalArg::Str(s)) => Some(s.as_str()),
                    _ => None,
                };
                let prompt = match args.get(3) {
                    Some(OrdinalArg::Str(s)) => Some(s.as_str()),
                    _ => None,
                };
                let flags = match args.get(4) {
                    Some(OrdinalArg::U32(f)) => *f,
                    _ => 0,
                };
                let dlg = RunFileDlgState::create(
                    parent,
                    working_dir,
                    title,
                    prompt,
                    flags,
                    &self.run_mru,
                    0x6100_0000,
                );
                self.active_run_dialog = Some(dlg);
                Ok(OrdinalReturn::Void)
            }
            64 => {
                // DriveType
                let Some(OrdinalArg::U32(idx)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::U32(self.drive_type(*idx as i32)))
            }
            66 => {
                // IsNetDrive
                let Some(OrdinalArg::U32(idx)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Bool(
                    self.drive_type(*idx as i32) == DRIVE_REMOTE,
                ))
            }
            75 => {
                // PathYetAnotherMakeUniqueName
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::Str(dir)), Some(OrdinalArg::Str(spec))) => Ok(
                        OrdinalReturn::Str(self.path_yet_another_make_unique_name(dir, spec)),
                    ),
                    _ => Err(E_INVALIDARG),
                }
            }
            100 => {
                // SHRestricted
                let Some(OrdinalArg::U32(rest)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::U32(self.sh_restricted(*rest)))
            }
            152 => {
                // ILGetSize
                let Some(OrdinalArg::Pidl(p)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::U32(p.il_get_size()))
            }
            153 => {
                // ILGetNext
                let Some(OrdinalArg::Pidl(p)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Pidl(
                    p.il_get_next().unwrap_or_else(ItemIdList::desktop_root),
                ))
            }
            155 | 195 => {
                // ILFree (#155) and SHFree (#195)
                let Some(OrdinalArg::U32(ptr)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                let _ = self.allocator.sh_free(*ptr);
                Ok(OrdinalReturn::Void)
            }
            157 | 162 => {
                // ILCreateFromPath (#157) and SHSimpleIDListFromPath (#162)
                let Some(OrdinalArg::Str(path)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Pidl(ItemIdList::from_simple_path(path)))
            }
            165 => {
                // SHCreateDirectory
                let Some(OrdinalArg::Str(path)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                self.add_vfs_dir(path);
                Ok(OrdinalReturn::U32(ERROR_SUCCESS))
            }
            196 => {
                // SHAlloc
                let Some(OrdinalArg::U32(sz)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::U32(self.allocator.sh_alloc(*sz as usize)))
            }
            680 => {
                // IsUserAnAdmin
                Ok(OrdinalReturn::Bool(self.is_user_an_admin()))
            }
            _ => Err(E_NOTIMPL),
        }
    }

    /// Dispatches a `shlwapi.dll` call by ordinal number.
    pub fn dispatch_shlwapi_ordinal(
        &mut self,
        ordinal: u16,
        args: &[OrdinalArg],
    ) -> Result<OrdinalReturn, u32> {
        match ordinal {
            8 => {
                // SHAllocShared(data, size, pid)
                let (data, size, pid) = match (args.first(), args.get(1), args.get(2)) {
                    (
                        Some(OrdinalArg::Bytes(b)),
                        Some(OrdinalArg::U32(sz)),
                        Some(OrdinalArg::U32(pid)),
                    ) => (Some(b.as_slice()), *sz as usize, *pid),
                    (Some(OrdinalArg::U32(sz)), Some(OrdinalArg::U32(pid)), _) => {
                        (None, *sz as usize, *pid)
                    }
                    _ => return Err(E_INVALIDARG),
                };
                Ok(OrdinalReturn::U32(
                    self.shared_mem.sh_alloc_shared(data, size, pid),
                ))
            }
            9 => {
                // SHLockShared(hData, pid)
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::U32(h)), Some(OrdinalArg::U32(pid))) => {
                        match self.shared_mem.sh_lock_shared(*h, *pid) {
                            Some(slice) => Ok(OrdinalReturn::Bytes(slice.to_vec())),
                            None => Err(E_ACCESSDENIED),
                        }
                    }
                    _ => Err(E_INVALIDARG),
                }
            }
            10 => {
                // SHUnlockShared(hData)
                let Some(OrdinalArg::U32(h)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Bool(self.shared_mem.sh_unlock_shared(*h)))
            }
            11 => {
                // SHFreeShared(hData, pid)
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::U32(h)), Some(OrdinalArg::U32(pid))) => {
                        Ok(OrdinalReturn::Bool(self.shared_mem.sh_free_shared(*h, *pid)))
                    }
                    _ => Err(E_INVALIDARG),
                }
            }
            16 => {
                // SHMapHandle(h, srcPid, dstPid, access, flags)
                match (
                    args.first(),
                    args.get(1),
                    args.get(2),
                    args.get(3),
                    args.get(4),
                ) {
                    (
                        Some(OrdinalArg::U32(h)),
                        Some(OrdinalArg::U32(src)),
                        Some(OrdinalArg::U32(dst)),
                        Some(OrdinalArg::U32(access)),
                        Some(OrdinalArg::U32(flags)),
                    ) => match self.shared_mem.sh_map_handle(*h, *src, *dst, *access, *flags) {
                        Some(new_h) => Ok(OrdinalReturn::U32(new_h)),
                        None => Err(E_ACCESSDENIED),
                    },
                    _ => Err(E_INVALIDARG),
                }
            }
            152 => {
                // StrCmpCW
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::Str(a)), Some(OrdinalArg::Str(b))) => {
                        let max_len = a.len().max(b.len());
                        Ok(OrdinalReturn::U32(str_cmp_nw(a, b, max_len) as u32))
                    }
                    _ => Err(E_INVALIDARG),
                }
            }
            154 => {
                // StrCmpICW
                match (args.first(), args.get(1)) {
                    (Some(OrdinalArg::Str(a)), Some(OrdinalArg::Str(b))) => {
                        let max_len = a.len().max(b.len());
                        Ok(OrdinalReturn::U32(str_cmp_niw(a, b, max_len) as u32))
                    }
                    _ => Err(E_INVALIDARG),
                }
            }
            158 => {
                // StrCmpNICW
                match (args.first(), args.get(1), args.get(2)) {
                    (
                        Some(OrdinalArg::Str(a)),
                        Some(OrdinalArg::Str(b)),
                        Some(OrdinalArg::U32(n)),
                    ) => Ok(OrdinalReturn::U32(str_cmp_niw(a, b, *n as usize) as u32)),
                    _ => Err(E_INVALIDARG),
                }
            }
            276 => {
                // WhichPlatform: PLATFORM_INTEGRATED = 2
                Ok(OrdinalReturn::U32(2))
            }
            346 => {
                // SHStrDupW
                let Some(OrdinalArg::Str(s)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                let utf16 = sh_str_dup_w(s)?;
                let mut bytes = Vec::with_capacity(utf16.len() * 2);
                for u in utf16 {
                    bytes.extend_from_slice(&u.to_le_bytes());
                }
                Ok(OrdinalReturn::Bytes(bytes))
            }
            437 => {
                // IsOS
                let Some(OrdinalArg::U32(dw_os)) = args.first() else {
                    return Err(E_INVALIDARG);
                };
                Ok(OrdinalReturn::Bool(self.os_profile.is_os(*dw_os)))
            }
            _ => Err(E_NOTIMPL),
        }
    }
}

fn norm_vfs_path(path: &str) -> String {
    let mut s = path.trim().replace('/', "\\").to_ascii_lowercase();
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shell_about_hash_split_and_dismiss() {
        let mut host = Shell32ShlwapiHost::new("C:", "Vida");
        let ret = host.shell_about_w(0x100, "Notepad#Windows Notepad", Some("Extra build info"), 7);
        assert_eq!(ret, 1);
        let dlg = host.active_about_dialog.as_mut().expect("about dialog");
        assert_eq!(dlg.tree.title, "About Notepad");
        assert_eq!(
            dlg.tree.get_dlg_item_text(IDC_ABOUT_APPNAME),
            Some("Windows Notepad")
        );
        assert_eq!(
            dlg.tree.get_dlg_item_text(IDC_ABOUT_OTHERSTUFF),
            Some("Extra build info")
        );
        assert_eq!(dlg.tree.get_dlg_item_text(IDC_ABOUT_USER_NAME), Some("Vida"));
        assert!(!dlg.dismissed);
        assert!(dlg.handle_message(WM_COMMAND, IDOK));
        assert!(dlg.dismissed);
        assert_eq!(dlg.end_dialog_code, IDOK as i32);
    }

    #[test]
    fn test_drag_and_drop_full_lifecycle_wide_and_ansi() {
        let mut dd = DragDropManager::new();
        assert!(!dd.is_accepting_files(0x200));
        assert!(dd
            .post_drop_files(0x200, &["C:\\a.txt"], DropPoint { x: 10, y: 20 }, false)
            .is_none());

        dd.drag_accept_files(0x200, true);
        assert!(dd.is_accepting_files(0x200));
        let hdrop = dd
            .post_drop_files(
                0x200,
                &["C:\\Users\\Vida\\doc.txt", "C:\\Windows\\notepad.exe"],
                DropPoint { x: 120, y: 80 },
                false,
            )
            .expect("hdrop");

        let msg = dd.pop_drop_message().expect("WM_DROPFILES queued");
        assert_eq!(msg.hwnd, 0x200);
        assert_eq!(msg.msg, WM_DROPFILES);
        assert_eq!(msg.hdrop, hdrop);

        // Count query
        assert_eq!(dd.drag_query_file_w(hdrop, 0xFFFF_FFFF, 0).return_count, 2);
        // Required length query (cch = 0)
        assert_eq!(dd.drag_query_file_w(hdrop, 0, 0).return_count, 21);
        // Full path copy
        let q0 = dd.drag_query_file_w(hdrop, 0, 260);
        assert_eq!(q0.copied_text.as_deref(), Some("C:\\Users\\Vida\\doc.txt"));
        assert_eq!(q0.return_count, 21);
        // Truncated copy (cch = 9 -> 8 chars + NUL)
        let q_trunc = dd.drag_query_file_w(hdrop, 1, 9);
        assert_eq!(q_trunc.copied_text.as_deref(), Some("C:\\Windo"));
        assert_eq!(q_trunc.return_count, 8);
        // ANSI query
        let qa = dd.drag_query_file_a(hdrop, 1, 260);
        assert_eq!(qa.copied_text.as_deref(), Some("C:\\Windows\\notepad.exe"));
        // Drop point in client area
        assert_eq!(dd.drag_query_point(hdrop), Some((DropPoint { x: 120, y: 80 }, true)));
        // Finish frees handle
        assert!(dd.drag_finish(hdrop));
        assert_eq!(dd.drag_query_file_w(hdrop, 0xFFFF_FFFF, 0).return_count, 0);
        assert!(dd.drag_query_point(hdrop).is_none());
    }

    #[test]
    fn test_dropfiles_binary_roundtrip_ansi() {
        let payload = DropFilesPayload {
            pt: DropPoint { x: 5, y: 15 },
            in_non_client: true,
            wide: false,
            files: vec!["C:\\one.txt".to_string(), "D:\\two.bin".to_string()],
        };
        let bytes = payload.to_bytes();
        assert_eq!(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]), 20);
        let parsed = DropFilesPayload::from_bytes(&bytes).expect("parse");
        assert_eq!(parsed, payload);
    }

    #[test]
    fn test_special_folders_recent_docs_and_tray_icons() {
        let mut host = Shell32ShlwapiHost::new("C:", "Vida");
        let docs = host
            .sh_get_special_folder_path_w(0, CSIDL_PERSONAL | CSIDL_FLAG_CREATE, false)
            .expect("My Documents");
        assert_eq!(docs, "C:\\Documents and Settings\\Vida\\My Documents");
        assert!(host.path_is_directory_w(&docs));

        host.sh_add_to_recent_docs(SHARD_PATHW, Some(RecentDocInput::PathW("C:\\a.txt".into())));
        host.sh_add_to_recent_docs(SHARD_PATHW, Some(RecentDocInput::PathW("C:\\b.txt".into())));
        host.sh_add_to_recent_docs(SHARD_PATHW, Some(RecentDocInput::PathW("c:\\A.TXT".into())));
        assert_eq!(host.recent_docs, vec!["c:\\A.TXT", "C:\\b.txt"]);
        host.sh_add_to_recent_docs(SHARD_PATHW, None);
        assert!(host.recent_docs.is_empty());

        let mut nid = NotifyIconDataW {
            hwnd: 0x300,
            u_id: 1,
            u_flags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
            u_callback_message: 0x8001,
            h_icon: 42,
            sz_tip: "Volume".into(),
            ..Default::default()
        };
        assert!(host.tray_icons.shell_notify_icon_w(NIM_ADD, &nid));
        assert!(!host.tray_icons.shell_notify_icon_w(NIM_ADD, &nid)); // duplicate rejected
        nid.u_flags = NIF_INFO | NIF_STATE;
        nid.sz_info_title = "Audio".into();
        nid.sz_info = "Muted".into();
        nid.dw_state = NIS_HIDDEN;
        nid.dw_state_mask = NIS_HIDDEN;
        assert!(host.tray_icons.shell_notify_icon_w(NIM_MODIFY, &nid));
        assert_eq!(host.tray_icons.visible_count(), 0);
        let entry = host.tray_icons.get(0x300, 1).expect("tray icon");
        assert_eq!(entry.tip, "Volume");
        assert_eq!(entry.last_balloon_body, "Muted");
        assert!(host.tray_icons.shell_notify_icon_w(NIM_DELETE, &nid));
        assert!(host.tray_icons.get(0x300, 1).is_none());
    }

    #[test]
    fn test_pidl_namespace_and_shell32_ordinals() {
        let mut host = Shell32ShlwapiHost::new("C:", "User");
        host.add_vfs_file("C:\\Work\\report.txt");
        host.restrictions.insert(REST_NORUN, 1);

        // #162 SHSimpleIDListFromPath -> #18 ILClone -> #152 ILGetSize -> SHGetPathFromIDListA
        let pidl = match host
            .dispatch_shell32_ordinal(162, &[OrdinalArg::Str("C:\\Work\\report.txt".into())])
            .expect("#162")
        {
            OrdinalReturn::Pidl(p) => p,
            other => panic!("unexpected {:?}", other),
        };
        assert_eq!(pidl.to_path_w().as_deref(), Some("C:\\Work\\report.txt"));
        assert_eq!(
            pidl.to_path_a().as_deref(),
            Some(b"C:\\Work\\report.txt".as_slice())
        );

        let sz = match host
            .dispatch_shell32_ordinal(152, &[OrdinalArg::Pidl(pidl.clone())])
            .expect("#152")
        {
            OrdinalReturn::U32(s) => s,
            other => panic!("unexpected {:?}", other),
        };
        assert_eq!(sz, pidl.bytes.len() as u32);

        // SHBindToParent
        let (parent, child) = host.sh_bind_to_parent(&pidl).expect("bind parent");
        assert_eq!(parent.path, "C:\\Work");
        assert_eq!(child.to_path_w().as_deref(), Some("report.txt"));

        // SHCreateItemFromParsingName
        let item = host
            .sh_create_item_from_parsing_name("C:\\Work\\report.txt")
            .expect("item");
        assert_eq!(item.get_display_name(SIGDN_NORMALDISPLAY).unwrap(), "report.txt");
        assert_eq!(
            item.get_display_name(SIGDN_URL).unwrap(),
            "file:///C:/Work/report.txt"
        );

        // #64 DriveType, #75 PathYetAnotherMakeUniqueName, #100 SHRestricted, #680 IsUserAnAdmin
        assert_eq!(
            host.dispatch_shell32_ordinal(64, &[OrdinalArg::U32(2)]).unwrap(),
            OrdinalReturn::U32(DRIVE_FIXED)
        );
        assert_eq!(
            host.dispatch_shell32_ordinal(
                75,
                &[
                    OrdinalArg::Str("C:\\Work".into()),
                    OrdinalArg::Str("report.txt".into()),
                ],
            )
            .unwrap(),
            OrdinalReturn::Str("C:\\Work\\report (2).txt".into())
        );
        assert_eq!(
            host.dispatch_shell32_ordinal(100, &[OrdinalArg::U32(REST_NORUN)]).unwrap(),
            OrdinalReturn::U32(1)
        );
        assert_eq!(
            host.dispatch_shell32_ordinal(680, &[]).unwrap(),
            OrdinalReturn::Bool(true)
        );

        // #61 RunFileDlg
        host.dispatch_shell32_ordinal(
            61,
            &[
                OrdinalArg::U32(0x400),
                OrdinalArg::Str("C:\\Work".into()),
                OrdinalArg::Str("Run Program".into()),
            ],
        )
        .expect("#61");
        let run_dlg = host.active_run_dialog.as_mut().expect("run dlg");
        run_dlg.set_command_text("cmd.exe");
        assert!(run_dlg.handle_command(IDOK));
        assert_eq!(run_dlg.submitted_command.as_deref(), Some("cmd.exe"));

        // #196 SHAlloc / #195 SHFree / #155 ILFree
        let ptr = match host
            .dispatch_shell32_ordinal(196, &[OrdinalArg::U32(64)])
            .unwrap()
        {
            OrdinalReturn::U32(p) => p,
            _ => unreachable!(),
        };
        assert_eq!(host.allocator.live_allocations(), 1);
        host.dispatch_shell32_ordinal(195, &[OrdinalArg::U32(ptr)])
            .unwrap();
        assert_eq!(host.allocator.live_allocations(), 0);
    }

    #[test]
    fn test_shlwapi_shared_memory_and_is_os_ordinals() {
        let mut host = Shell32ShlwapiHost::default();
        // #8 SHAllocShared
        let h1 = match host
            .dispatch_shlwapi_ordinal(
                8,
                &[
                    OrdinalArg::Bytes(b"hello".to_vec()),
                    OrdinalArg::U32(5),
                    OrdinalArg::U32(1001),
                ],
            )
            .unwrap()
        {
            OrdinalReturn::U32(h) => h,
            _ => unreachable!(),
        };
        // #9 SHLockShared
        assert_eq!(
            host.dispatch_shlwapi_ordinal(9, &[OrdinalArg::U32(h1), OrdinalArg::U32(1001)])
                .unwrap(),
            OrdinalReturn::Bytes(b"hello".to_vec())
        );
        assert_eq!(host.shared_mem.lock_count(h1), Some(1));
        // #10 SHUnlockShared
        assert_eq!(
            host.dispatch_shlwapi_ordinal(10, &[OrdinalArg::U32(h1)]).unwrap(),
            OrdinalReturn::Bool(true)
        );
        assert_eq!(host.shared_mem.lock_count(h1), Some(0));
        // #16 SHMapHandle from pid 1001 to pid 2002
        let h2 = match host
            .dispatch_shlwapi_ordinal(
                16,
                &[
                    OrdinalArg::U32(h1),
                    OrdinalArg::U32(1001),
                    OrdinalArg::U32(2002),
                    OrdinalArg::U32(0),
                    OrdinalArg::U32(0),
                ],
            )
            .unwrap()
        {
            OrdinalReturn::U32(h) => h,
            _ => unreachable!(),
        };
        assert_eq!(
            host.dispatch_shlwapi_ordinal(9, &[OrdinalArg::U32(h2), OrdinalArg::U32(2002)])
                .unwrap(),
            OrdinalReturn::Bytes(b"hello".to_vec())
        );
        // Wrong PID rejected
        assert_eq!(
            host.dispatch_shlwapi_ordinal(9, &[OrdinalArg::U32(h2), OrdinalArg::U32(9999)]),
            Err(E_ACCESSDENIED)
        );

        // #437 IsOS
        assert_eq!(
            host.dispatch_shlwapi_ordinal(437, &[OrdinalArg::U32(OS_XPORGREATER)])
                .unwrap(),
            OrdinalReturn::Bool(true)
        );
        assert_eq!(
            host.dispatch_shlwapi_ordinal(437, &[OrdinalArg::U32(OS_VISTAORGREATER)])
                .unwrap(),
            OrdinalReturn::Bool(false)
        );
        assert_eq!(
            host.dispatch_shlwapi_ordinal(437, &[OrdinalArg::U32(OS_PROFESSIONAL)])
                .unwrap(),
            OrdinalReturn::Bool(true)
        );
    }

    #[test]
    fn test_shreg_us_hkcu_hklm_fallback_and_stream() {
        let mut reg = ShRegUsStore::new();
        reg.set_hive_value(
            HKEY_LOCAL_MACHINE,
            "Software\\Microsoft\\Notepad",
            "fWrap",
            RegValue::Dword(1),
        );
        reg.set_hive_value(
            HKEY_LOCAL_MACHINE,
            "Software\\Microsoft\\Notepad",
            "StatusBar",
            RegValue::Sz("YES".into()),
        );
        // Falls back to HKLM when HKCU absent
        assert_eq!(
            reg.sh_reg_get_us_value_w("Software\\Microsoft\\Notepad", "fWrap", false, None)
                .unwrap(),
            RegValue::Dword(1)
        );
        assert!(reg.sh_reg_get_bool_us_value_w(
            "Software\\Microsoft\\Notepad",
            "StatusBar",
            false,
            false
        ));

        // Override in HKCU
        assert_eq!(
            reg.sh_reg_set_us_value_w(
                "Software\\Microsoft\\Notepad",
                "fWrap",
                RegValue::Dword(0),
                SHREGSET_FORCE_HKCU
            ),
            ERROR_SUCCESS
        );
        assert_eq!(
            reg.sh_reg_get_us_value_w("Software\\Microsoft\\Notepad", "fWrap", false, None)
                .unwrap(),
            RegValue::Dword(0)
        );
        // fIgnoreHKCU reads HKLM value again
        assert_eq!(
            reg.sh_reg_get_us_value_w("Software\\Microsoft\\Notepad", "fWrap", true, None)
                .unwrap(),
            RegValue::Dword(1)
        );

        // SHOpenRegStream2W write + commit + read back
        let mut st = reg
            .sh_open_reg_stream2_w(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Notepad",
                "WindowPlacement",
                STGM_READWRITE,
            )
            .expect("open write stream");
        assert_eq!(st.write(&[1, 2, 3, 4]).unwrap(), 4);
        assert_eq!(reg.commit_reg_stream(&mut st), S_OK);
        let mut st_read = reg
            .sh_open_reg_stream2_w(
                HKEY_CURRENT_USER,
                "Software\\Microsoft\\Notepad",
                "WindowPlacement",
                STGM_READ,
            )
            .expect("open read stream");
        assert_eq!(st_read.read(4), vec![1, 2, 3, 4]);
    }

    #[test]
    fn test_shlwapi_strings_format_and_paths() {
        assert_eq!(
            wnsprintf_w(
                64,
                "Item %04d: %-6s 0x%X %%",
                &[
                    FormatArg::Int(42),
                    FormatArg::Str("ok"),
                    FormatArg::Uint(0xBEEF),
                ]
            ),
            "Item 0042: ok     0xBEEF %"
        );
        // Truncation to cch_dest - 1
        assert_eq!(wnsprintf_w(6, "abcdefgh", &[]), "abcde");

        assert_eq!(
            path_remove_args_w("\"C:\\Program Files\\app.exe\" /v --flag"),
            "\"C:\\Program Files\\app.exe\""
        );
        assert_eq!(path_remove_args_w("notepad.exe readme.txt"), "notepad.exe");
        assert_eq!(path_remove_blanks_w("   C:\\temp\\a.txt  "), "C:\\temp\\a.txt");
        assert_eq!(path_unquote_spaces_w("\"C:\\My Docs\""), "C:\\My Docs");
        assert_eq!(path_unquote_spaces_w("\"C:\\Unmatched"), "\"C:\\Unmatched");
        assert!(path_is_network_path_w("\\\\server\\share\\file.txt", &[]));
        assert!(path_is_network_path_w("Z:\\data.bin", &[25]));
        assert!(!path_is_network_path_w("C:\\data.bin", &[25]));
        assert_eq!(
            path_common_prefix_w("C:\\Windows\\System32\\cmd.exe", "c:\\windows\\notepad.exe"),
            "C:\\Windows"
        );
        assert_eq!(
            path_compact_path_ex_w("C:\\Users\\Vida\\Documents\\report.txt", 20),
            "C:\\Us...\\report.txt"
        );

        assert_eq!(str_chr_w("hello", 'l'), Some(2));
        assert_eq!(str_chr_a(b"hello", b'o'), Some(4));
        assert_eq!(str_str_iw("Hello World", "WORLD"), Some(6));
        assert_eq!(str_cmp_niw("Shell32.dll", "SHELL32.EXE", 7), 0);
        assert_eq!(str_cmp_nia(b"AbCd", b"abce", 4), -1);
        assert_eq!(str_cat_buff_w("abc", "defgh", 6), "abcde");
        assert_eq!(str_to_int_w("  -1234xyz"), -1234);
        assert_eq!(str_to_int_a(b"+987\0"), 987);
        assert_eq!(str_to_int_ex_w("0x1A2B", STIF_SUPPORT_HEX), Some(0x1A2B));
        assert_eq!(sh_str_dup_w("AB").unwrap(), vec![0x0041, 0x0042, 0x0000]);
    }

    #[test]
    fn test_ordinal_lookup_metadata() {
        assert_eq!(lookup_shell32_ordinal(61).unwrap().name, "RunFileDlg");
        assert_eq!(lookup_shell32_ordinal(100).unwrap().name, "SHRestricted");
        assert_eq!(lookup_shell32_ordinal(680).unwrap().name, "IsUserAnAdmin");
        assert_eq!(lookup_shlwapi_ordinal(8).unwrap().name, "SHAllocShared");
        assert_eq!(lookup_shlwapi_ordinal(437).unwrap().name, "IsOS");
    }
}
