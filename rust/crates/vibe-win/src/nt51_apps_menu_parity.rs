#![forbid(unsafe_code)]

//! Wave 231: 1:1 NT 5.1 parity sweep of menus, accelerators, dialogs, and command
//! dispatch for Notepad, Task Manager, Calculator, Paint, Registry Editor, and
//! Control Panel.
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `shell/osshell/accesory/notepad/notepad.rc`, `notepad.h`, `notepad.dlg`, `notepad.c`
//! - `shell/applets/taskmgr/taskmgr.rc`, `resource.h`
//! - `shell/osshell/accesory/calc/calc.rc`, `resource.h`, `scicalc.h`, `scikeys.c`
//! - `shell/osshell/accesory/mspaint/mspaint.rc`, `resource.h`, `toolbox.cpp`, `colorsrc.cpp`
//! - `public/sdk/inc/mfc42/afxres.h` (MFC standard IDs used by `mspaint.rc`)
//! - `base/fs/utils/regedit/regedit.rc`, `regresid.h`
//! - `shell/shell32/shell32.rc`, `shell/shell32/selfreg.inx` (Control Panel categories and applets)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

/// Win32 virtual-key constants used by NT 5.1 accelerator tables.
pub mod vk {
    pub const VK_BACK: u16 = 0x08;
    pub const VK_TAB: u16 = 0x09;
    pub const VK_RETURN: u16 = 0x0D;
    pub const VK_ESCAPE: u16 = 0x1B;
    pub const VK_PRIOR: u16 = 0x21;
    pub const VK_NEXT: u16 = 0x22;
    pub const VK_INSERT: u16 = 0x2D;
    pub const VK_DELETE: u16 = 0x2E;
    pub const VK_ADD: u16 = 0x6B;
    pub const VK_SUBTRACT: u16 = 0x6D;
    pub const VK_F1: u16 = 0x70;
    pub const VK_F2: u16 = 0x71;
    pub const VK_F3: u16 = 0x72;
    pub const VK_F4: u16 = 0x73;
    pub const VK_F5: u16 = 0x74;
    pub const VK_F6: u16 = 0x75;
    pub const VK_F7: u16 = 0x76;
    pub const VK_F8: u16 = 0x77;
    pub const VK_F9: u16 = 0x78;
    pub const VK_F10: u16 = 0x79;
    pub const VK_F11: u16 = 0x7A;
    pub const VK_F12: u16 = 0x7B;
}

/// Win32 `ACCEL` `fVirt` flag bits (`winuser.h`).
pub mod accel_flags {
    pub const VIRTKEY: u8 = 0x01;
    pub const NOINVERT: u8 = 0x02;
    pub const SHIFT: u8 = 0x04;
    pub const CONTROL: u8 = 0x08;
    pub const ALT: u8 = 0x10;
    pub const ASCII: u8 = 0x00;
}

/// Single entry from a Win32 `ACCELERATORS` resource table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcceleratorEntry {
    pub key: u16,
    pub command_id: u16,
    pub flags: u8,
}

impl AcceleratorEntry {
    pub const fn new(key: u16, command_id: u16, flags: u8) -> Self {
        Self {
            key,
            command_id,
            flags,
        }
    }

    pub const fn matches(self, key: u16, ctrl: bool, shift: bool, alt: bool) -> bool {
        let want_ctrl = (self.flags & accel_flags::CONTROL) != 0;
        let want_shift = (self.flags & accel_flags::SHIFT) != 0;
        let want_alt = (self.flags & accel_flags::ALT) != 0;
        self.key == key && want_ctrl == ctrl && want_shift == shift && want_alt == alt
    }
}

/// Kind of entry in a Win32 `MENU` / `MENUEX` resource.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuItemKind {
    Command,
    Popup,
    Separator,
}

/// Static specification of a single Win32 menu item or submenu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuItemSpec {
    pub id: u16,
    pub label: &'static str,
    pub shortcut_text: &'static str,
    pub kind: MenuItemKind,
    pub default_checked: bool,
    pub default_grayed: bool,
    pub children: &'static [MenuItemSpec],
}

impl MenuItemSpec {
    pub const fn cmd(id: u16, label: &'static str, shortcut_text: &'static str) -> Self {
        Self {
            id,
            label,
            shortcut_text,
            kind: MenuItemKind::Command,
            default_checked: false,
            default_grayed: false,
            children: &[],
        }
    }

    pub const fn cmd_checked(id: u16, label: &'static str, shortcut_text: &'static str) -> Self {
        Self {
            id,
            label,
            shortcut_text,
            kind: MenuItemKind::Command,
            default_checked: true,
            default_grayed: false,
            children: &[],
        }
    }

    pub const fn cmd_grayed(id: u16, label: &'static str, shortcut_text: &'static str) -> Self {
        Self {
            id,
            label,
            shortcut_text,
            kind: MenuItemKind::Command,
            default_checked: false,
            default_grayed: true,
            children: &[],
        }
    }

    pub const fn popup(id: u16, label: &'static str, children: &'static [MenuItemSpec]) -> Self {
        Self {
            id,
            label,
            shortcut_text: "",
            kind: MenuItemKind::Popup,
            default_checked: false,
            default_grayed: false,
            children,
        }
    }

    pub const fn sep() -> Self {
        Self {
            id: 0,
            label: "",
            shortcut_text: "",
            kind: MenuItemKind::Separator,
            default_checked: false,
            default_grayed: false,
            children: &[],
        }
    }

    pub const fn sep_with_id(id: u16) -> Self {
        Self {
            id,
            label: "",
            shortcut_text: "",
            kind: MenuItemKind::Separator,
            default_checked: false,
            default_grayed: false,
            children: &[],
        }
    }
}

/// Top-level Win32 `MENU` / `MENUEX` resource specification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuBarSpec {
    pub resource_id: u16,
    pub name: &'static str,
    pub menus: &'static [MenuItemSpec],
}

/// Dialog template metadata verified from NT 5.1 `.rc` / `.dlg` files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DialogSpec {
    pub resource_id: u16,
    pub caption: &'static str,
    pub width_du: u16,
    pub height_du: u16,
    pub control_ids: &'static [u16],
}

/// Inbox application identifier covered by Wave 231.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxApp {
    Notepad,
    TaskManager,
    Calculator,
    Paint,
    Regedit,
    ControlPanel,
}

/// Translates a key chord against a Win32 accelerator table.
pub fn translate_accelerator(
    table: &[AcceleratorEntry],
    key: u16,
    ctrl: bool,
    shift: bool,
    alt: bool,
) -> Option<u16> {
    for entry in table {
        if entry.matches(key, ctrl, shift, alt) {
            return Some(entry.command_id);
        }
    }
    None
}

/// Searches a menu tree recursively for the first item matching `command_id`.
pub fn find_menu_item(
    items: &'static [MenuItemSpec],
    command_id: u16,
) -> Option<&'static MenuItemSpec> {
    for item in items {
        if item.kind == MenuItemKind::Command && item.id == command_id {
            return Some(item);
        }
        if !item.children.is_empty() {
            if let Some(found) = find_menu_item(item.children, command_id) {
                return Some(found);
            }
        }
    }
    None
}

/// Collects every non-separator command ID from a menu tree in depth-first order.
pub fn collect_menu_command_ids(items: &[MenuItemSpec]) -> Vec<u16> {
    let mut out = Vec::new();
    collect_menu_command_ids_inner(items, &mut out);
    out
}

fn collect_menu_command_ids_inner(items: &[MenuItemSpec], out: &mut Vec<u16>) {
    for item in items {
        if item.kind == MenuItemKind::Command {
            out.push(item.id);
        }
        if !item.children.is_empty() {
            collect_menu_command_ids_inner(item.children, out);
        }
    }
}

/// Strips Win32 `&` mnemonic markers from a menu label (`"F&ormat"` -> `"Format"`).
pub fn strip_mnemonic(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut chars = label.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '&' {
            if chars.peek() == Some(&'&') {
                out.push('&');
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

// =============================================================================
// 1. NOTEPAD (shell/osshell/accesory/notepad/notepad.rc, notepad.h, notepad.dlg)
// =============================================================================

pub mod notepad {
    use super::*;
    use accel_flags::*;

    pub mod cmd {
        // Menu resource ID
        pub const ID_MENUBAR: u16 = 1;

        // File menu (notepad.h lines 60-66)
        pub const M_NEW: u16 = 1;
        pub const M_OPEN: u16 = 2;
        pub const M_SAVE: u16 = 3;
        pub const M_SAVEAS: u16 = 4;
        pub const M_PAGESETUP: u16 = 5;
        pub const M_PRINT: u16 = 6;
        pub const M_EXIT: u16 = 7;

        // Edit menu (notepad.h lines 69-80)
        pub const M_UNDO: u16 = 16;
        pub const M_CUT: u16 = 0x0300; // WM_CUT
        pub const M_COPY: u16 = 0x0301; // WM_COPY
        pub const M_PASTE: u16 = 0x0302; // WM_PASTE
        pub const M_CLEAR: u16 = 0x0303; // WM_CLEAR
        pub const M_FIND: u16 = 21;
        pub const M_FINDNEXT: u16 = 22;
        pub const M_REPLACE: u16 = 23;
        pub const M_GOTO: u16 = 24;
        pub const M_SELECTALL: u16 = 25;
        pub const M_DATETIME: u16 = 26;
        pub const M_STATUSBAR: u16 = 27;

        // Format menu (notepad.h lines 83-84)
        pub const M_WW: u16 = 32;
        pub const M_SETFONT: u16 = 33;

        // Help menu (notepad.h lines 87-88)
        pub const M_HELP: u16 = 64;
        pub const M_ABOUT: u16 = 65;

        // Dialog IDs (notepad.h lines 46-49)
        pub const IDD_ABORTPRINT: u16 = 11;
        pub const IDD_PAGESETUP: u16 = 12;
        pub const IDD_SAVEDIALOG: u16 = 13;
        pub const IDD_GOTODIALOG: u16 = 14;

        // Control IDs (notepad.h lines 53-55, 92-100)
        pub const ID_EDIT: u16 = 15;
        pub const ID_FILENAME: u16 = 20;
        pub const ID_PAGENUMBER: u16 = 21;
        pub const ID_HEADER: u16 = 30;
        pub const ID_FOOTER: u16 = 31;
        pub const IDC_FILETYPE: u16 = 257;
        pub const IDC_GOTO: u16 = 258;
        pub const IDC_ENCODING: u16 = 259;
    }

    /// `NP_FILETYPE` encoding options from `notepad.h` and `notepad.rc` (`IDS_FT_*`).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum FileEncoding {
        Ansi = 0,
        Unicode = 1,
        UnicodeBigEndian = 2,
        Utf8 = 3,
    }

    impl FileEncoding {
        pub const fn label(self) -> &'static str {
            match self {
                Self::Ansi => "ANSI",
                Self::Unicode => "Unicode",
                Self::UnicodeBigEndian => "Unicode big endian",
                Self::Utf8 => "UTF-8",
            }
        }
    }

    const FILE_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::M_NEW, "&New", "Ctrl+N"),
        MenuItemSpec::cmd(cmd::M_OPEN, "&Open...", "Ctrl+O"),
        MenuItemSpec::cmd(cmd::M_SAVE, "&Save", "Ctrl+S"),
        MenuItemSpec::cmd(cmd::M_SAVEAS, "Save &As...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::M_PAGESETUP, "Page Set&up...", ""),
        MenuItemSpec::cmd(cmd::M_PRINT, "&Print...", "Ctrl+P"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::M_EXIT, "E&xit", ""),
    ];

    const EDIT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::M_UNDO, "&Undo", "Ctrl+Z"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd_grayed(cmd::M_CUT, "Cu&t", "Ctrl+X"),
        MenuItemSpec::cmd_grayed(cmd::M_COPY, "&Copy", "Ctrl+C"),
        MenuItemSpec::cmd_grayed(cmd::M_PASTE, "&Paste", "Ctrl+V"),
        MenuItemSpec::cmd_grayed(cmd::M_CLEAR, "De&lete", "Del"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::M_FIND, "&Find...", "Ctrl+F"),
        MenuItemSpec::cmd(cmd::M_FINDNEXT, "Find &Next", "F3"),
        MenuItemSpec::cmd(cmd::M_REPLACE, "&Replace...", "Ctrl+H"),
        MenuItemSpec::cmd(cmd::M_GOTO, "&Go To...", "Ctrl+G"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::M_SELECTALL, "Select &All", "Ctrl+A"),
        MenuItemSpec::cmd(cmd::M_DATETIME, "Time/&Date", "F5"),
    ];

    const FORMAT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::M_WW, "&Word Wrap", ""),
        MenuItemSpec::cmd(cmd::M_SETFONT, "&Font...", ""),
    ];

    const VIEW_ITEMS: &[MenuItemSpec] = &[MenuItemSpec::cmd(cmd::M_STATUSBAR, "&Status Bar", "")];

    const HELP_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::M_HELP, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::M_ABOUT, "&About Notepad", ""),
    ];

    const TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_ITEMS),
        MenuItemSpec::popup(0, "&Edit", EDIT_ITEMS),
        MenuItemSpec::popup(0, "F&ormat", FORMAT_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_ITEMS),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    pub const MAIN_MENU: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::ID_MENUBAR,
        name: "ID_MENUBAR",
        menus: TOP_MENUS,
    };

    /// Exact `MainAcc` accelerator table from `notepad.rc` lines 76-95.
    pub const MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(b'N' as u16, cmd::M_NEW, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'O' as u16, cmd::M_OPEN, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'S' as u16, cmd::M_SAVE, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'P' as u16, cmd::M_PRINT, VIRTKEY | CONTROL),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::M_COPY, VIRTKEY | CONTROL),
        AcceleratorEntry::new(vk::VK_F1, cmd::M_HELP, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F3, cmd::M_FINDNEXT, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F5, cmd::M_DATETIME, VIRTKEY),
        AcceleratorEntry::new(b'G' as u16, cmd::M_GOTO, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'F' as u16, cmd::M_FIND, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'H' as u16, cmd::M_REPLACE, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_BACK, cmd::M_UNDO, VIRTKEY | ALT),
        AcceleratorEntry::new(b'Z' as u16, cmd::M_UNDO, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'X' as u16, cmd::M_CUT, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'C' as u16, cmd::M_COPY, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'V' as u16, cmd::M_PASTE, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'A' as u16, cmd::M_SELECTALL, VIRTKEY | CONTROL),
    ];

    /// Dialog templates from `notepad.dlg`.
    pub const DIALOGS: &[DialogSpec] = &[
        DialogSpec {
            resource_id: cmd::IDD_ABORTPRINT,
            caption: "Notepad",
            width_du: 200,
            height_du: 64,
            control_ids: &[cmd::ID_FILENAME, cmd::ID_PAGENUMBER],
        },
        DialogSpec {
            resource_id: cmd::IDD_PAGESETUP,
            caption: "Page Setup",
            width_du: 356,
            height_du: 196,
            control_ids: &[cmd::ID_HEADER, cmd::ID_FOOTER],
        },
        DialogSpec {
            resource_id: cmd::IDD_GOTODIALOG,
            caption: "Goto line",
            width_du: 180,
            height_du: 57,
            control_ids: &[cmd::IDC_GOTO],
        },
    ];

    /// Action returned by `NotepadState::dispatch_command`.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum NotepadAction {
        NewDocument,
        OpenDialog,
        SaveDocument,
        SaveAsDialog,
        PageSetupDialog,
        PrintDialog,
        ExitRequested,
        Undo,
        Cut,
        Copy,
        Paste,
        DeleteSelection,
        FindDialog,
        FindNext,
        ReplaceDialog,
        GotoDialog,
        GotoDisabledByWordWrap,
        SelectAll,
        InsertTimeDate,
        WordWrapToggled {
            word_wrap: bool,
            status_bar_visible: bool,
            status_bar_enabled: bool,
        },
        FontDialog,
        StatusBarToggled(bool),
        StatusBarDisabledByWordWrap,
        HelpTopics,
        AboutDialog,
        Unhandled(u16),
    }

    /// Interactive NT 5.1 Notepad menu and status-bar state machine.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct NotepadState {
        pub document_title: String,
        pub encoding: FileEncoding,
        pub word_wrap: bool,
        pub status_bar_visible: bool,
        pub status_bar_enabled: bool,
        pub status_bar_before_wrap: bool,
        pub caret_line: u32,
        pub caret_col: u32,
        pub has_selection: bool,
        pub clipboard_has_text: bool,
        pub modified: bool,
    }

    impl Default for NotepadState {
        fn default() -> Self {
            Self {
                document_title: "Untitled".to_string(),
                encoding: FileEncoding::Ansi,
                word_wrap: false,
                status_bar_visible: false,
                status_bar_enabled: true,
                status_bar_before_wrap: false,
                caret_line: 1,
                caret_col: 1,
                has_selection: false,
                clipboard_has_text: false,
                modified: false,
            }
        }
    }

    impl NotepadState {
        /// Window title format from `notepad.rc` (`IDS_UNTITLED` + `IDS_NOTEPAD`).
        pub fn window_title(&self) -> String {
            format!("{} - Notepad", self.document_title)
        }

        /// Exact `IDS_LINECOL` status bar text from `notepad.rc` line 170:
        /// `"   Ln %d, Col %d  "`.
        pub fn status_bar_text(&self) -> String {
            format!("   Ln {}, Col {}  ", self.caret_line, self.caret_col)
        }

        /// Matches NT 5.1 `notepad.c` lines 824-871 for `M_WW` and `M_STATUSBAR`.
        pub fn dispatch_command(&mut self, command_id: u16) -> NotepadAction {
            match command_id {
                cmd::M_NEW => {
                    self.document_title = "Untitled".to_string();
                    self.caret_line = 1;
                    self.caret_col = 1;
                    self.modified = false;
                    NotepadAction::NewDocument
                }
                cmd::M_OPEN => NotepadAction::OpenDialog,
                cmd::M_SAVE => {
                    self.modified = false;
                    NotepadAction::SaveDocument
                }
                cmd::M_SAVEAS => NotepadAction::SaveAsDialog,
                cmd::M_PAGESETUP => NotepadAction::PageSetupDialog,
                cmd::M_PRINT => NotepadAction::PrintDialog,
                cmd::M_EXIT => NotepadAction::ExitRequested,
                cmd::M_UNDO => NotepadAction::Undo,
                cmd::M_CUT => NotepadAction::Cut,
                cmd::M_COPY => NotepadAction::Copy,
                cmd::M_PASTE => NotepadAction::Paste,
                cmd::M_CLEAR => NotepadAction::DeleteSelection,
                cmd::M_FIND => NotepadAction::FindDialog,
                cmd::M_FINDNEXT => NotepadAction::FindNext,
                cmd::M_REPLACE => NotepadAction::ReplaceDialog,
                cmd::M_GOTO => {
                    if self.word_wrap {
                        NotepadAction::GotoDisabledByWordWrap
                    } else {
                        NotepadAction::GotoDialog
                    }
                }
                cmd::M_SELECTALL => NotepadAction::SelectAll,
                cmd::M_DATETIME => {
                    self.modified = true;
                    NotepadAction::InsertTimeDate
                }
                cmd::M_WW => {
                    self.word_wrap = !self.word_wrap;
                    if self.word_wrap {
                        self.status_bar_before_wrap = self.status_bar_visible;
                        self.status_bar_visible = false;
                        self.status_bar_enabled = false;
                    } else {
                        self.status_bar_enabled = true;
                        self.status_bar_visible = self.status_bar_before_wrap;
                    }
                    NotepadAction::WordWrapToggled {
                        word_wrap: self.word_wrap,
                        status_bar_visible: self.status_bar_visible,
                        status_bar_enabled: self.status_bar_enabled,
                    }
                }
                cmd::M_SETFONT => NotepadAction::FontDialog,
                cmd::M_STATUSBAR => {
                    if !self.status_bar_enabled {
                        NotepadAction::StatusBarDisabledByWordWrap
                    } else {
                        self.status_bar_visible = !self.status_bar_visible;
                        NotepadAction::StatusBarToggled(self.status_bar_visible)
                    }
                }
                cmd::M_HELP => NotepadAction::HelpTopics,
                cmd::M_ABOUT => NotepadAction::AboutDialog,
                other => NotepadAction::Unhandled(other),
            }
        }
    }
}

// =============================================================================
// 2. TASK MANAGER (shell/applets/taskmgr/taskmgr.rc, resource.h)
// =============================================================================

pub mod taskmgr {
    use super::*;
    use accel_flags::*;

    pub mod cmd {
        // Menu resource IDs (taskmgr/resource.h)
        pub const IDR_MAINMENU_TASK: u16 = 106;
        pub const IDR_PROC_CONTEXT: u16 = 111;
        pub const IDR_TASK_CONTEXT: u16 = 117;
        pub const IDR_TASKVIEW: u16 = 119;
        pub const IDR_MAINMENU_PERF: u16 = 120;
        pub const IDR_MAINMENU_PROC: u16 = 121;
        pub const IDR_TRAYMENU: u16 = 128;
        pub const IDR_MAINMENU_NET: u16 = 2400;
        pub const IDR_MAINMENU_USER: u16 = 3200;
        pub const IDR_USER_CONTEXT: u16 = 3201;
        pub const IDR_POPUP_SHUTDOWN: u16 = 4001;

        // Networking commands
        pub const IDM_BYTESSENT: u16 = 2401;
        pub const IDM_BYTESRECEIVED: u16 = 2402;
        pub const IDM_BYTESTOTAL: u16 = 2403;
        pub const IDM_NETCOL: u16 = 2404;
        pub const IDM_SHOWALLDATA: u16 = 2405;
        pub const IDM_NETRESET: u16 = 2406;
        pub const IDM_AUTOSIZE: u16 = 2407;
        pub const IDM_SHOWSCALE: u16 = 2408;
        pub const IDM_TABALWAYSACTIVE: u16 = 2410;

        // Users commands
        pub const IDM_SENDMESSAGE: u16 = 3210;
        pub const IDM_CONNECT: u16 = 3211;
        pub const IDM_DISCONNECT: u16 = 3212;
        pub const IDM_REMOTECONTROL: u16 = 3213;
        pub const IDM_LOGOFF: u16 = 3215;
        pub const IDM_SHOWDOMAINNAMES: u16 = 3220;

        // Shut Down menu commands
        pub const IDM_MENU_SHUTDOWN: u16 = 4000;
        pub const IDM_HIBERNATE: u16 = 4002;
        pub const IDM_SHUTDOWN: u16 = 4003;
        pub const IDM_STANDBY: u16 = 4004;
        pub const IDM_RESTART: u16 = 4005;
        pub const IDM_LOGOFF_CURRENTUSER: u16 = 4006;
        pub const IDM_SWITCHUSER: u16 = 4007;
        pub const IDM_DISCONNECT_CURRENTUSER: u16 = 4008;
        pub const IDM_EJECT: u16 = 4009;
        pub const IDM_LOCKWORKSTATION: u16 = 4010;

        // Core File / Options / View / Windows / Help commands
        pub const IDM_TASK_TILEVERT: u16 = 30043;
        pub const IDM_RUN: u16 = 40001;
        pub const IDM_EXIT: u16 = 40002;
        pub const IDM_ALWAYSONTOP: u16 = 40006;
        pub const IDM_MINIMIZEONUSE: u16 = 40007;
        pub const IDM_LARGEICONS: u16 = 40015;
        pub const IDM_SMALLICONS: u16 = 40016;
        pub const IDM_DETAILS: u16 = 40017;
        pub const IDM_ALLCPUS: u16 = 40018;
        pub const IDM_MULTIGRAPH: u16 = 40019;
        pub const IDM_ABOUT: u16 = 40021;
        pub const IDM_HIGH: u16 = 40022;
        pub const IDM_NORMAL: u16 = 40023;
        pub const IDM_LOW: u16 = 40024;
        pub const IDM_PAUSED: u16 = 40025;
        pub const IDM_PROC_DEBUG: u16 = 40027;
        pub const IDM_PROC_TERMINATE: u16 = 40028;
        pub const IDM_PROC_REALTIME: u16 = 40029;
        pub const IDM_PROC_ABOVENORMAL: u16 = 40030;
        pub const IDM_PROC_HIGH: u16 = 40031;
        pub const IDM_PROC_NORMAL: u16 = 40032;
        pub const IDM_PROC_BELOWNORMAL: u16 = 40033;
        pub const IDM_PROC_LOW: u16 = 40034;
        pub const IDM_TASK_MINIMIZE: u16 = 40039;
        pub const IDM_TASK_MAXIMIZE: u16 = 40040;
        pub const IDM_TASK_CASCADE: u16 = 40041;
        pub const IDM_TASK_TILEHORZ: u16 = 40042;
        pub const IDM_TASK_SWITCHTO: u16 = 40044;
        pub const IDM_TASK_BRINGTOFRONT: u16 = 40045;
        pub const IDM_TASK_ENDTASK: u16 = 40046;
        pub const IDM_TASK_FINDPROCESS: u16 = 40047;
        pub const IDM_HELP: u16 = 40049;
        pub const IDM_PROCCOLS: u16 = 40052;
        pub const IDM_REFRESH: u16 = 40053;
        pub const IDM_AFFINITY: u16 = 40055;
        pub const IDM_KERNELTIMES: u16 = 40056;
        pub const IDM_HIDE: u16 = 40063;
        pub const IDM_RESTORETASKMAN: u16 = 40064;
        pub const IDM_HIDEWHENMIN: u16 = 40065;
        pub const IDM_SHOW16BIT: u16 = 40098;
        pub const IDC_NEXTTAB: u16 = 40100;
        pub const IDC_PREVTAB: u16 = 40101;
        pub const IDM_ENDTREE: u16 = 40105;
        pub const IDM_USERCOLS: u16 = 40109;

        // Accelerator target control IDs
        pub const IDC_SWITCHTO: u16 = 1048;
        pub const IDC_BRINGTOFRONT: u16 = 1049;
        pub const IDC_ENDTASK: u16 = 1050;
    }

    /// Five NT 5.1 Task Manager tabs in exact order (`IDS_TASKPAGETITLE`..`IDS_USERPAGETITLE`).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum TaskMgrTab {
        Applications = 0,
        Processes = 1,
        Performance = 2,
        Networking = 3,
        Users = 4,
    }

    impl TaskMgrTab {
        pub const ALL: [TaskMgrTab; 5] = [
            TaskMgrTab::Applications,
            TaskMgrTab::Processes,
            TaskMgrTab::Performance,
            TaskMgrTab::Networking,
            TaskMgrTab::Users,
        ];

        pub const fn title(self) -> &'static str {
            match self {
                Self::Applications => "Applications",
                Self::Processes => "Processes",
                Self::Performance => "Performance",
                Self::Networking => "Networking",
                Self::Users => "Users",
            }
        }

        pub const fn next(self) -> Self {
            match self {
                Self::Applications => Self::Processes,
                Self::Processes => Self::Performance,
                Self::Performance => Self::Networking,
                Self::Networking => Self::Users,
                Self::Users => Self::Applications,
            }
        }

        pub const fn prev(self) -> Self {
            match self {
                Self::Applications => Self::Users,
                Self::Processes => Self::Applications,
                Self::Performance => Self::Processes,
                Self::Networking => Self::Performance,
                Self::Users => Self::Networking,
            }
        }

        pub const fn menu_bar(self) -> &'static MenuBarSpec {
            match self {
                Self::Applications => &MENU_APPLICATIONS,
                Self::Processes => &MENU_PROCESSES,
                Self::Performance => &MENU_PERFORMANCE,
                Self::Networking => &MENU_NETWORKING,
                Self::Users => &MENU_USERS,
            }
        }
    }

    /// Update Speed intervals verified from `taskmgr.rc` string table lines 1003-1006.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum UpdateSpeed {
        High,   // 500 ms (twice per second)
        Normal, // 2000 ms (every two seconds)
        Low,    // 4000 ms (every four seconds)
        Paused, // 0 ms (manual F5 only)
    }

    impl UpdateSpeed {
        pub const fn interval_ms(self) -> u32 {
            match self {
                Self::High => 500,
                Self::Normal => 2000,
                Self::Low => 4000,
                Self::Paused => 0,
            }
        }
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum CpuHistoryMode {
        OneGraphAllCpus,
        OneGraphPerCpu,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum TaskViewMode {
        LargeIcons,
        SmallIcons,
        Details,
    }

    const UPDATE_SPEED_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_HIGH, "&High", ""),
        MenuItemSpec::cmd(cmd::IDM_NORMAL, "&Normal", ""),
        MenuItemSpec::cmd(cmd::IDM_LOW, "&Low", ""),
        MenuItemSpec::cmd(cmd::IDM_PAUSED, "&Paused", ""),
    ];

    const FILE_STD_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_RUN, "&New Task (Run...)", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_EXIT, "E&xit Task Manager", ""),
    ];

    const FILE_NET_ITEMS: &[MenuItemSpec] =
        &[MenuItemSpec::cmd(cmd::IDM_EXIT, "E&xit Task Manager", "")];

    const OPTIONS_STD_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_ALWAYSONTOP, "&Always On Top", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_MINIMIZEONUSE, "&Minimize On Use", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_HIDEWHENMIN, "&Hide When Minimized", ""),
    ];

    const OPTIONS_PROC_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_ALWAYSONTOP, "&Always On Top", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_MINIMIZEONUSE, "&Minimize On Use", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_HIDEWHENMIN, "&Hide When Minimized", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_SHOW16BIT, "&Show 16-bit tasks", ""),
    ];

    const OPTIONS_NET_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_ALWAYSONTOP, "&Always On Top", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_MINIMIZEONUSE, "&Minimize On Use", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_HIDEWHENMIN, "&Hide When Minimized", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd_checked(cmd::IDM_TABALWAYSACTIVE, "&Tab Always Active", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_SHOWALLDATA, "Show &Cumulative Data", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_AUTOSIZE, "A&uto Scale", ""),
        MenuItemSpec::cmd(cmd::IDM_NETRESET, "&Reset", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_SHOWSCALE, "&Show Scale", ""),
    ];

    const OPTIONS_USER_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_ALWAYSONTOP, "&Always On Top", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_MINIMIZEONUSE, "&Minimize On Use", ""),
        MenuItemSpec::cmd_checked(cmd::IDM_HIDEWHENMIN, "&Hide When Minimized", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_SHOWDOMAINNAMES, "&Show Full Account Name", ""),
    ];

    const VIEW_TASK_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_REFRESH, "&Refresh Now", "F5"),
        MenuItemSpec::popup(0, "&Update Speed", UPDATE_SPEED_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_LARGEICONS, "Lar&ge Icons", ""),
        MenuItemSpec::cmd(cmd::IDM_SMALLICONS, "S&mall Icons", ""),
        MenuItemSpec::cmd(cmd::IDM_DETAILS, "&Details", ""),
    ];

    const VIEW_PROC_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_REFRESH, "&Refresh Now", "F5"),
        MenuItemSpec::popup(0, "&Update Speed", UPDATE_SPEED_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_PROCCOLS, "&Select Columns...", ""),
    ];

    const CPU_HISTORY_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_ALLCPUS, "&One Graph, All CPUs", ""),
        MenuItemSpec::cmd(cmd::IDM_MULTIGRAPH, "One Graph &Per CPU", ""),
    ];

    const VIEW_PERF_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_REFRESH, "&Refresh Now", "F5"),
        MenuItemSpec::popup(0, "&Update Speed", UPDATE_SPEED_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::popup(0, "&CPU History", CPU_HISTORY_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_KERNELTIMES, "&Show Kernel Times", ""),
    ];

    const NET_HISTORY_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_BYTESSENT, "Bytes &Sent", "(Red)"),
        MenuItemSpec::cmd(cmd::IDM_BYTESRECEIVED, "Bytes &Received", "(Yellow)"),
        MenuItemSpec::cmd(cmd::IDM_BYTESTOTAL, "Bytes &Total", "(Green)"),
    ];

    const VIEW_NET_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_REFRESH, "&Refresh Now", "F5"),
        MenuItemSpec::popup(0, "&Update Speed", UPDATE_SPEED_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::popup(0, "&Network Adapter History", NET_HISTORY_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_NETCOL, "&Select Columns...", ""),
    ];

    const VIEW_USER_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_REFRESH, "&Refresh Now", "F5"),
        MenuItemSpec::popup(0, "&Update Speed", UPDATE_SPEED_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_USERCOLS, "&Select Columns...", ""),
    ];

    const WINDOWS_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_TASK_TILEHORZ, "Tile &Horizontally", ""),
        MenuItemSpec::cmd(cmd::IDM_TASK_TILEVERT, "Tile &Vertically", ""),
        MenuItemSpec::cmd(cmd::IDM_TASK_MINIMIZE, "&Minimize", ""),
        MenuItemSpec::cmd(cmd::IDM_TASK_MAXIMIZE, "Ma&ximize", ""),
        MenuItemSpec::cmd(cmd::IDM_TASK_CASCADE, "&Cascade", ""),
        MenuItemSpec::cmd(cmd::IDM_TASK_BRINGTOFRONT, "&Bring To Front", ""),
    ];

    const HELP_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_HELP, "Task Manager &Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_ABOUT, "&About Task Manager", ""),
    ];

    const TASK_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_STD_ITEMS),
        MenuItemSpec::popup(0, "&Options", OPTIONS_STD_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_TASK_ITEMS),
        MenuItemSpec::popup(0, "&Windows", WINDOWS_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_MENU_SHUTDOWN, "Sh&ut Down", ""),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    const PROC_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_STD_ITEMS),
        MenuItemSpec::popup(0, "&Options", OPTIONS_PROC_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_PROC_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_MENU_SHUTDOWN, "Sh&ut Down", ""),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    const PERF_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_STD_ITEMS),
        MenuItemSpec::popup(0, "&Options", OPTIONS_STD_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_PERF_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_MENU_SHUTDOWN, "Sh&ut Down", ""),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    const NET_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_NET_ITEMS),
        MenuItemSpec::popup(0, "&Options", OPTIONS_NET_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_NET_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_MENU_SHUTDOWN, "Sh&ut Down", ""),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    const USER_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_STD_ITEMS),
        MenuItemSpec::popup(0, "&Options", OPTIONS_USER_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_USER_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_MENU_SHUTDOWN, "Sh&ut Down", ""),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    pub const MENU_APPLICATIONS: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDR_MAINMENU_TASK,
        name: "IDR_MAINMENU_TASK",
        menus: TASK_TOP_MENUS,
    };

    pub const MENU_PROCESSES: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDR_MAINMENU_PROC,
        name: "IDR_MAINMENU_PROC",
        menus: PROC_TOP_MENUS,
    };

    pub const MENU_PERFORMANCE: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDR_MAINMENU_PERF,
        name: "IDR_MAINMENU_PERF",
        menus: PERF_TOP_MENUS,
    };

    pub const MENU_NETWORKING: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDR_MAINMENU_NET,
        name: "IDR_MAINMENU_NET",
        menus: NET_TOP_MENUS,
    };

    pub const MENU_USERS: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDR_MAINMENU_USER,
        name: "IDR_MAINMENU_USER",
        menus: USER_TOP_MENUS,
    };

    const PRIORITY_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_PROC_REALTIME, "&Realtime", ""),
        MenuItemSpec::cmd(cmd::IDM_PROC_HIGH, "&High", ""),
        MenuItemSpec::cmd(cmd::IDM_PROC_ABOVENORMAL, "&AboveNormal", ""),
        MenuItemSpec::cmd(cmd::IDM_PROC_NORMAL, "&Normal", ""),
        MenuItemSpec::cmd(cmd::IDM_PROC_BELOWNORMAL, "&BelowNormal", ""),
        MenuItemSpec::cmd(cmd::IDM_PROC_LOW, "&Low", ""),
    ];

    pub const PROC_CONTEXT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_PROC_TERMINATE, "&End Process", ""),
        MenuItemSpec::cmd(cmd::IDM_ENDTREE, "End Process &Tree", ""),
        MenuItemSpec::cmd(cmd::IDM_PROC_DEBUG, "&Debug", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::popup(0, "Set &Priority", PRIORITY_ITEMS),
        MenuItemSpec::cmd(cmd::IDM_AFFINITY, "Set &Affinity...", ""),
    ];

    /// Exact `IDR_ACCELERATORS` table from `taskmgr.rc` lines 886-899.
    pub const MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(vk::VK_DELETE, cmd::IDC_ENDTASK, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_ESCAPE, cmd::IDM_HIDE, VIRTKEY | SHIFT | NOINVERT),
        AcceleratorEntry::new(vk::VK_F1, cmd::IDM_HELP, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_F5, cmd::IDM_REFRESH, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_RETURN, cmd::IDC_SWITCHTO, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(
            vk::VK_RETURN,
            cmd::IDC_BRINGTOFRONT,
            VIRTKEY | SHIFT | NOINVERT,
        ),
        AcceleratorEntry::new(vk::VK_TAB, cmd::IDC_NEXTTAB, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(
            vk::VK_TAB,
            cmd::IDC_PREVTAB,
            VIRTKEY | SHIFT | CONTROL | NOINVERT,
        ),
        AcceleratorEntry::new(vk::VK_PRIOR, cmd::IDC_PREVTAB, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_NEXT, cmd::IDC_NEXTTAB, VIRTKEY | CONTROL | NOINVERT),
    ];

    /// Interactive NT 5.1 Task Manager state machine.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct TaskMgrState {
        pub active_tab: TaskMgrTab,
        pub always_on_top: bool,
        pub minimize_on_use: bool,
        pub hide_when_minimized: bool,
        pub show_16bit_tasks: bool,
        pub show_kernel_times: bool,
        pub update_speed: UpdateSpeed,
        pub cpu_history: CpuHistoryMode,
        pub task_view_mode: TaskViewMode,
        pub refresh_count: u32,
        pub process_count: u32,
        pub cpu_usage_percent: u8,
        pub commit_charge_kb: u64,
        pub commit_limit_kb: u64,
        pub exit_requested: bool,
    }

    impl Default for TaskMgrState {
        fn default() -> Self {
            Self {
                active_tab: TaskMgrTab::Applications,
                always_on_top: false,
                minimize_on_use: true,
                hide_when_minimized: true,
                show_16bit_tasks: true,
                show_kernel_times: false,
                update_speed: UpdateSpeed::Normal,
                cpu_history: CpuHistoryMode::OneGraphPerCpu,
                task_view_mode: TaskViewMode::Details,
                refresh_count: 0,
                process_count: 24,
                cpu_usage_percent: 2,
                commit_charge_kb: 118_420,
                commit_limit_kb: 1_248_576,
                exit_requested: false,
            }
        }
    }

    impl TaskMgrState {
        /// Exact 3-part NT 5.1 Task Manager status bar text (`IDS_FMTPROCS`,
        /// `IDS_FMTCPU`, `IDS_FMTMEMK` from `taskmgr.rc` lines 1192-1195).
        pub fn status_bar_parts(&self) -> [String; 3] {
            [
                format!("Processes: {}", self.process_count),
                format!("CPU Usage: {}%", self.cpu_usage_percent),
                format!(
                    "Commit Charge: {}K / {}K",
                    self.commit_charge_kb, self.commit_limit_kb
                ),
            ]
        }

        pub fn status_bar_summary(&self) -> String {
            let [p0, p1, p2] = self.status_bar_parts();
            format!("{} | {} | {}", p0, p1, p2)
        }

        pub fn dispatch_command(&mut self, command_id: u16) -> bool {
            match command_id {
                cmd::IDM_EXIT => {
                    self.exit_requested = true;
                    true
                }
                cmd::IDM_ALWAYSONTOP => {
                    self.always_on_top = !self.always_on_top;
                    true
                }
                cmd::IDM_MINIMIZEONUSE => {
                    self.minimize_on_use = !self.minimize_on_use;
                    true
                }
                cmd::IDM_HIDEWHENMIN => {
                    self.hide_when_minimized = !self.hide_when_minimized;
                    true
                }
                cmd::IDM_SHOW16BIT => {
                    self.show_16bit_tasks = !self.show_16bit_tasks;
                    true
                }
                cmd::IDM_REFRESH => {
                    self.refresh_count = self.refresh_count.saturating_add(1);
                    true
                }
                cmd::IDM_HIGH => {
                    self.update_speed = UpdateSpeed::High;
                    true
                }
                cmd::IDM_NORMAL => {
                    self.update_speed = UpdateSpeed::Normal;
                    true
                }
                cmd::IDM_LOW => {
                    self.update_speed = UpdateSpeed::Low;
                    true
                }
                cmd::IDM_PAUSED => {
                    self.update_speed = UpdateSpeed::Paused;
                    true
                }
                cmd::IDM_ALLCPUS => {
                    self.cpu_history = CpuHistoryMode::OneGraphAllCpus;
                    true
                }
                cmd::IDM_MULTIGRAPH => {
                    self.cpu_history = CpuHistoryMode::OneGraphPerCpu;
                    true
                }
                cmd::IDM_KERNELTIMES => {
                    self.show_kernel_times = !self.show_kernel_times;
                    true
                }
                cmd::IDM_LARGEICONS => {
                    self.task_view_mode = TaskViewMode::LargeIcons;
                    true
                }
                cmd::IDM_SMALLICONS => {
                    self.task_view_mode = TaskViewMode::SmallIcons;
                    true
                }
                cmd::IDM_DETAILS => {
                    self.task_view_mode = TaskViewMode::Details;
                    true
                }
                cmd::IDC_NEXTTAB => {
                    self.active_tab = self.active_tab.next();
                    true
                }
                cmd::IDC_PREVTAB => {
                    self.active_tab = self.active_tab.prev();
                    true
                }
                _ => false,
            }
        }
    }
}

// =============================================================================
// 3. CALCULATOR (shell/osshell/accesory/calc/calc.rc, resource.h, scikeys.c)
// =============================================================================

pub mod calc {
    use super::*;
    use accel_flags::*;

    pub mod cmd {
        // Menu resource IDs (calc/resource.h lines 13-16)
        pub const IDM_CALCMENU: u16 = 106;
        pub const IDM_DECCALCMENU: u16 = 107;
        pub const IDM_HEXCALCMENU: u16 = 108;

        // Menu command IDs (calc/resource.h lines 20-37)
        pub const IDM_COPY: u16 = 300;
        pub const IDM_PASTE: u16 = 301;
        pub const IDM_ABOUT: u16 = 302;
        pub const IDM_USE_SEPARATOR: u16 = 303;
        pub const IDM_SC: u16 = 304;
        pub const IDM_SSC: u16 = 305;
        pub const IDM_HEX: u16 = 306;
        pub const IDM_DEC: u16 = 307;
        pub const IDM_OCT: u16 = 308;
        pub const IDM_BIN: u16 = 309;
        pub const IDM_QWORD: u16 = 310;
        pub const IDM_DWORD: u16 = 311;
        pub const IDM_WORD: u16 = 312;
        pub const IDM_BYTE: u16 = 313;
        pub const IDM_DEG: u16 = 314;
        pub const IDM_RAD: u16 = 315;
        pub const IDM_GRAD: u16 = 316;
        pub const IDM_HELPTOPICS: u16 = 317;

        // Button control IDs (calc/resource.h lines 62-141)
        pub const IDC_SIGN: u16 = 80;
        pub const IDC_CLEAR: u16 = 81;
        pub const IDC_CENTR: u16 = 82;
        pub const IDC_BACK: u16 = 83;
        pub const IDC_STAT: u16 = 84;
        pub const IDC_PNT: u16 = 85;
        pub const IDC_AND: u16 = 86;
        pub const IDC_OR: u16 = 87;
        pub const IDC_XOR: u16 = 88;
        pub const IDC_LSHF: u16 = 89;
        pub const IDC_DIV: u16 = 90;
        pub const IDC_MUL: u16 = 91;
        pub const IDC_ADD: u16 = 92;
        pub const IDC_SUB: u16 = 93;
        pub const IDC_MOD: u16 = 94;
        pub const IDC_PWR: u16 = 95;
        pub const IDC_CHOP: u16 = 96;
        pub const IDC_COM: u16 = 97;
        pub const IDC_SIN: u16 = 98;
        pub const IDC_COS: u16 = 99;
        pub const IDC_TAN: u16 = 100;
        pub const IDC_LN: u16 = 101;
        pub const IDC_LOG: u16 = 102;
        pub const IDC_SQRT: u16 = 103;
        pub const IDC_SQR: u16 = 104;
        pub const IDC_CUB: u16 = 105;
        pub const IDC_FAC: u16 = 106;
        pub const IDC_REC: u16 = 107;
        pub const IDC_DMS: u16 = 108;
        pub const IDC_PERCENT: u16 = 109;
        pub const IDC_FE: u16 = 110;
        pub const IDC_PI: u16 = 111;
        pub const IDC_EQU: u16 = 112;
        pub const IDC_MCLEAR: u16 = 113;
        pub const IDC_RECALL: u16 = 114;
        pub const IDC_STORE: u16 = 115;
        pub const IDC_MPLUS: u16 = 116;
        pub const IDC_EXP: u16 = 117;
        pub const IDC_AVE: u16 = 118;
        pub const IDC_B_SUM: u16 = 119;
        pub const IDC_DEV: u16 = 120;
        pub const IDC_DATA: u16 = 121;
        pub const IDC_OPENP: u16 = 122;
        pub const IDC_CLOSEP: u16 = 123;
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
        pub const IDC_A: u16 = 134;
        pub const IDC_B: u16 = 135;
        pub const IDC_C: u16 = 136;
        pub const IDC_D: u16 = 137;
        pub const IDC_E: u16 = 138;
        pub const IDC_F: u16 = 139;
        pub const IDC_INV: u16 = 140;
        pub const IDC_HYP: u16 = 141;
    }

    /// Key text RGB colors from `calc/scikeys.c` lines 5-12.
    pub const COLOR_RED: (u8, u8, u8) = (255, 0, 0);
    pub const COLOR_BLUE: (u8, u8, u8) = (0, 0, 255);
    pub const COLOR_PURPLE: (u8, u8, u8) = (255, 0, 255);

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct CalcButtonSpec {
        pub id: u16,
        pub label: &'static str,
        pub text_rgb: (u8, u8, u8),
    }

    /// All 27 Standard mode buttons from `IDD_STANDARD` (`calc.rc` lines 153-181)
    /// with exact text colors from `scikeys.c` (including `1/x` override to blue
    /// in Standard mode at `scikeys.c` line 105).
    pub const STANDARD_BUTTONS: &[CalcButtonSpec] = &[
        CalcButtonSpec { id: cmd::IDC_BACK, label: "Backspace", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_CENTR, label: "CE", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_CLEAR, label: "C", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_MCLEAR, label: "MC", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_RECALL, label: "MR", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_STORE, label: "MS", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_MPLUS, label: "M+", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_7, label: "7", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_8, label: "8", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_9, label: "9", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_DIV, label: "/", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_SQRT, label: "sqrt", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_4, label: "4", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_5, label: "5", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_6, label: "6", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_MUL, label: "*", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_PERCENT, label: "%", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_1, label: "1", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_2, label: "2", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_3, label: "3", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_SUB, label: "-", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_REC, label: "1/x", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_0, label: "0", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_SIGN, label: "+/-", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_PNT, label: ".", text_rgb: COLOR_BLUE },
        CalcButtonSpec { id: cmd::IDC_ADD, label: "+", text_rgb: COLOR_RED },
        CalcButtonSpec { id: cmd::IDC_EQU, label: "=", text_rgb: COLOR_RED },
    ];

    const EDIT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_COPY, "&Copy", "Ctrl+C"),
        MenuItemSpec::cmd(cmd::IDM_PASTE, "&Paste", "Ctrl+V"),
    ];

    const VIEW_STD_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_SSC, "S&tandard", ""),
        MenuItemSpec::cmd(cmd::IDM_SC, "&Scientific", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_USE_SEPARATOR, "D&igit grouping", ""),
    ];

    const VIEW_SCI_DEC_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_SSC, "S&tandard", ""),
        MenuItemSpec::cmd(cmd::IDM_SC, "&Scientific", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_HEX, "&Hex", "F5"),
        MenuItemSpec::cmd(cmd::IDM_DEC, "&Decimal", "F6"),
        MenuItemSpec::cmd(cmd::IDM_OCT, "&Octal", "F7"),
        MenuItemSpec::cmd(cmd::IDM_BIN, "&Binary", "F8"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_DEG, "D&egrees", "F2"),
        MenuItemSpec::cmd(cmd::IDM_RAD, "&Radians", "F3"),
        MenuItemSpec::cmd(cmd::IDM_GRAD, "&Grads", "F4"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_USE_SEPARATOR, "D&igit grouping", ""),
    ];

    const VIEW_SCI_HEX_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_SSC, "S&tandard", ""),
        MenuItemSpec::cmd(cmd::IDM_SC, "&Scientific", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_HEX, "&Hex", "F5"),
        MenuItemSpec::cmd(cmd::IDM_DEC, "&Decimal", "F6"),
        MenuItemSpec::cmd(cmd::IDM_OCT, "&Octal", "F7"),
        MenuItemSpec::cmd(cmd::IDM_BIN, "&Binary", "F8"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_QWORD, "&Qword", "F12"),
        MenuItemSpec::cmd(cmd::IDM_DWORD, "Dwo&rd", "F2"),
        MenuItemSpec::cmd(cmd::IDM_WORD, "&Word", "F3"),
        MenuItemSpec::cmd(cmd::IDM_BYTE, "B&yte", "F4"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_USE_SEPARATOR, "D&igit grouping", ""),
    ];

    const HELP_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_HELPTOPICS, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::IDM_ABOUT, "&About Calculator", ""),
    ];

    const STD_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&Edit", EDIT_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_STD_ITEMS),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    const SCI_DEC_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&Edit", EDIT_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_SCI_DEC_ITEMS),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    const SCI_HEX_TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&Edit", EDIT_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_SCI_HEX_ITEMS),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    pub const MENU_STANDARD: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDM_CALCMENU,
        name: "IDM_CALCMENU",
        menus: STD_TOP_MENUS,
    };

    pub const MENU_SCIENTIFIC_DEC: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDM_DECCALCMENU,
        name: "IDM_DECCALCMENU",
        menus: SCI_DEC_TOP_MENUS,
    };

    pub const MENU_SCIENTIFIC_HEX: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDM_HEXCALCMENU,
        name: "IDM_HEXCALCMENU",
        menus: SCI_HEX_TOP_MENUS,
    };

    /// Core keyboard accelerators verified from `IDA_ACCELTABLE` (`calc.rc` lines 331-435).
    pub const MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(b'C' as u16, cmd::IDM_COPY, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'V' as u16, cmd::IDM_PASTE, VIRTKEY | CONTROL),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::IDM_COPY, VIRTKEY | CONTROL),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::IDM_PASTE, VIRTKEY | SHIFT),
        AcceleratorEntry::new(vk::VK_BACK, cmd::IDC_BACK, VIRTKEY),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::IDC_CENTR, VIRTKEY),
        AcceleratorEntry::new(vk::VK_ESCAPE, cmd::IDC_CLEAR, VIRTKEY),
        AcceleratorEntry::new(vk::VK_RETURN, cmd::IDC_EQU, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F2, cmd::IDM_DEG, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F3, cmd::IDM_RAD, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F4, cmd::IDM_GRAD, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F5, cmd::IDM_HEX, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F6, cmd::IDM_DEC, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F7, cmd::IDM_OCT, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F8, cmd::IDM_BIN, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F9, cmd::IDC_SIGN, VIRTKEY),
        AcceleratorEntry::new(vk::VK_F12, cmd::IDM_QWORD, VIRTKEY),
        AcceleratorEntry::new(b'M' as u16, cmd::IDC_STORE, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'P' as u16, cmd::IDC_MPLUS, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'L' as u16, cmd::IDC_MCLEAR, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'R' as u16, cmd::IDC_RECALL, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'S' as u16, cmd::IDC_STAT, VIRTKEY | CONTROL),
        AcceleratorEntry::new(b'K' as u16, cmd::IDM_ABOUT, VIRTKEY | SHIFT | CONTROL),
    ];

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum CalcMode {
        Standard,
        Scientific,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum CalcRadix {
        Hex = 16,
        Dec = 10,
        Oct = 8,
        Bin = 2,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum AngleMode {
        Degrees,
        Radians,
        Grads,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum WordWidth {
        Qword,
        Dword,
        Word,
        Byte,
    }

    /// Interactive NT 5.1 Calculator menu and mode state.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct CalcState {
        pub mode: CalcMode,
        pub radix: CalcRadix,
        pub angle_mode: AngleMode,
        pub word_width: WordWidth,
        pub digit_grouping: bool,
        pub inv: bool,
        pub hyp: bool,
    }

    impl Default for CalcState {
        fn default() -> Self {
            Self {
                mode: CalcMode::Standard,
                radix: CalcRadix::Dec,
                angle_mode: AngleMode::Degrees,
                word_width: WordWidth::Qword,
                digit_grouping: false,
                inv: false,
                hyp: false,
            }
        }
    }

    impl CalcState {
        pub const fn active_menu(&self) -> &'static MenuBarSpec {
            match self.mode {
                CalcMode::Standard => &MENU_STANDARD,
                CalcMode::Scientific => match self.radix {
                    CalcRadix::Dec => &MENU_SCIENTIFIC_DEC,
                    CalcRadix::Hex | CalcRadix::Oct | CalcRadix::Bin => &MENU_SCIENTIFIC_HEX,
                },
            }
        }

        pub fn dispatch_command(&mut self, command_id: u16) -> bool {
            match command_id {
                cmd::IDM_SSC => {
                    self.mode = CalcMode::Standard;
                    self.radix = CalcRadix::Dec;
                    true
                }
                cmd::IDM_SC => {
                    self.mode = CalcMode::Scientific;
                    true
                }
                cmd::IDM_USE_SEPARATOR => {
                    self.digit_grouping = !self.digit_grouping;
                    true
                }
                cmd::IDM_HEX if self.mode == CalcMode::Scientific => {
                    self.radix = CalcRadix::Hex;
                    true
                }
                cmd::IDM_DEC if self.mode == CalcMode::Scientific => {
                    self.radix = CalcRadix::Dec;
                    true
                }
                cmd::IDM_OCT if self.mode == CalcMode::Scientific => {
                    self.radix = CalcRadix::Oct;
                    true
                }
                cmd::IDM_BIN if self.mode == CalcMode::Scientific => {
                    self.radix = CalcRadix::Bin;
                    true
                }
                cmd::IDM_DEG if self.mode == CalcMode::Scientific => {
                    if self.radix == CalcRadix::Dec {
                        self.angle_mode = AngleMode::Degrees;
                    } else {
                        // F2 maps to Dword when in non-decimal integer mode (calc.rc line 370)
                        self.word_width = WordWidth::Dword;
                    }
                    true
                }
                cmd::IDM_RAD if self.mode == CalcMode::Scientific => {
                    if self.radix == CalcRadix::Dec {
                        self.angle_mode = AngleMode::Radians;
                    } else {
                        self.word_width = WordWidth::Word;
                    }
                    true
                }
                cmd::IDM_GRAD if self.mode == CalcMode::Scientific => {
                    if self.radix == CalcRadix::Dec {
                        self.angle_mode = AngleMode::Grads;
                    } else {
                        self.word_width = WordWidth::Byte;
                    }
                    true
                }
                cmd::IDM_QWORD if self.mode == CalcMode::Scientific => {
                    self.word_width = WordWidth::Qword;
                    true
                }
                cmd::IDM_DWORD if self.mode == CalcMode::Scientific => {
                    self.word_width = WordWidth::Dword;
                    true
                }
                cmd::IDM_WORD if self.mode == CalcMode::Scientific => {
                    self.word_width = WordWidth::Word;
                    true
                }
                cmd::IDM_BYTE if self.mode == CalcMode::Scientific => {
                    self.word_width = WordWidth::Byte;
                    true
                }
                cmd::IDC_INV => {
                    self.inv = !self.inv;
                    true
                }
                cmd::IDC_HYP => {
                    self.hyp = !self.hyp;
                    true
                }
                cmd::IDM_COPY | cmd::IDM_PASTE | cmd::IDM_HELPTOPICS | cmd::IDM_ABOUT => true,
                _ => false,
            }
        }
    }
}

// =============================================================================
// 4. PAINT (shell/osshell/accesory/mspaint/mspaint.rc, resource.h, toolbox.cpp)
// =============================================================================

pub mod paint {
    use super::*;
    use accel_flags::*;

    pub mod cmd {
        pub const ID_MAINFRAME: u16 = 2;

        // MFC standard commands (public/sdk/inc/mfc42/afxres.h)
        pub const ID_FILE_NEW: u16 = 0xE100;
        pub const ID_FILE_OPEN: u16 = 0xE101;
        pub const ID_FILE_SAVE: u16 = 0xE103;
        pub const ID_FILE_SAVE_AS: u16 = 0xE104;
        pub const ID_FILE_PAGE_SETUP: u16 = 0xE105;
        pub const ID_FILE_PRINT: u16 = 0xE107;
        pub const ID_FILE_PRINT_PREVIEW: u16 = 0xE109;
        pub const ID_FILE_MRU_FILE1: u16 = 0xE110;
        pub const ID_EDIT_CLEAR: u16 = 0xE120;
        pub const ID_EDIT_COPY: u16 = 0xE122;
        pub const ID_EDIT_CUT: u16 = 0xE123;
        pub const ID_EDIT_PASTE: u16 = 0xE125;
        pub const ID_EDIT_SELECT_ALL: u16 = 0xE12A;
        pub const ID_EDIT_UNDO: u16 = 0xE12B;
        pub const ID_EDIT_REDO: u16 = 0xE12C;
        pub const ID_APP_ABOUT: u16 = 0xE140;
        pub const ID_APP_EXIT: u16 = 0xE141;
        pub const ID_HELP: u16 = 0xE146;
        pub const ID_VIEW_STATUS_BAR: u16 = 0xE801;

        // Paint-specific menu & accelerator commands (mspaint/resource.h)
        pub const IDMX_SMALLERBRUSH: u16 = 6810;
        pub const IDMX_LARGERBRUSH: u16 = 6811;
        pub const IDM_TGLOPAQUE: u16 = 6868;
        pub const IDM_EDITCOLORS: u16 = 6869;
        pub const ID_FILE_SEND: u16 = 37662;
        pub const ID_EDIT_COPY_TO: u16 = 37663;
        pub const ID_EDIT_PASTE_FROM: u16 = 37664;
        pub const ID_FILE_SCAN_NEW: u16 = 37666;
        pub const ID_VIEW_ZOOM_100: u16 = 37670;
        pub const ID_VIEW_ZOOM_400: u16 = 37671;
        pub const ID_VIEW_ZOOM: u16 = 37672;
        pub const ID_VIEW_VIEW_PICTURE: u16 = 37673;
        pub const ID_VIEW_THUMBNAIL: u16 = 37676;
        pub const ID_VIEW_GRID: u16 = 37677;
        pub const ID_VIEW_TEXT_TOOLBAR: u16 = 37678;
        pub const ID_IMAGE_FLIP_ROTATE: u16 = 37680;
        pub const ID_IMAGE_STRETCH_SKEW: u16 = 37681;
        pub const ID_IMAGE_INVERT_COLORS: u16 = 37682;
        pub const ID_IMAGE_ATTRIBUTES: u16 = 37683;
        pub const ID_IMAGE_CLEAR_IMAGE: u16 = 37684;
        pub const ID_FILE_SETASWALLPAPER_C: u16 = 57675;
        pub const ID_FILE_SETASWALLPAPER_T: u16 = 57677;
        pub const ID_ESCAPE: u16 = 57692;
        pub const ID_VIEW_TOOL_BOX: u16 = 59415;
        pub const ID_VIEW_COLOR_BOX: u16 = 59416;

        // 16-tool box IDs (mspaint/resource.h lines 83-100)
        pub const IDMB_PICKTOOL: u16 = 620;
        pub const IDMB_PICKRGNTOOL: u16 = 621;
        pub const IDMX_TEXTTOOL: u16 = 622;
        pub const IDMB_FILLTOOL: u16 = 623;
        pub const IDMB_LINETOOL: u16 = 624;
        pub const IDMB_AIRBSHTOOL: u16 = 627;
        pub const IDMB_CURVETOOL: u16 = 628;
        pub const IDMB_POLYGONTOOL: u16 = 632;
        pub const IDMB_RNDRECTTOOL: u16 = 634;
        pub const IDMB_PENCILTOOL: u16 = 636;
        pub const IDMB_ERASERTOOL: u16 = 637;
        pub const IDMB_ZOOMTOOL: u16 = 638;
        pub const IDMY_PICKCOLOR: u16 = 639;
        pub const IDMB_CBRUSHTOOL: u16 = 640;
        pub const IDMB_RECTTOOL: u16 = 641;
        pub const IDMB_ELLIPSETOOL: u16 = 643;
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct PaintToolSpec {
        pub id: u16,
        pub name: &'static str,
    }

    /// Exact 16-tool box order from `mspaint/toolbox.cpp` (`rgidm[]`, lines 47-72).
    pub const TOOLBOX_16: [PaintToolSpec; 16] = [
        PaintToolSpec { id: cmd::IDMB_PICKRGNTOOL, name: "Free-Form Select" },
        PaintToolSpec { id: cmd::IDMB_PICKTOOL, name: "Select" },
        PaintToolSpec { id: cmd::IDMB_ERASERTOOL, name: "Eraser/Color Eraser" },
        PaintToolSpec { id: cmd::IDMB_FILLTOOL, name: "Fill With Color" },
        PaintToolSpec { id: cmd::IDMY_PICKCOLOR, name: "Pick Color" },
        PaintToolSpec { id: cmd::IDMB_ZOOMTOOL, name: "Magnifier" },
        PaintToolSpec { id: cmd::IDMB_PENCILTOOL, name: "Pencil" },
        PaintToolSpec { id: cmd::IDMB_CBRUSHTOOL, name: "Brush" },
        PaintToolSpec { id: cmd::IDMB_AIRBSHTOOL, name: "Airbrush" },
        PaintToolSpec { id: cmd::IDMX_TEXTTOOL, name: "Text" },
        PaintToolSpec { id: cmd::IDMB_LINETOOL, name: "Line" },
        PaintToolSpec { id: cmd::IDMB_CURVETOOL, name: "Curve" },
        PaintToolSpec { id: cmd::IDMB_RECTTOOL, name: "Rectangle" },
        PaintToolSpec { id: cmd::IDMB_POLYGONTOOL, name: "Polygon" },
        PaintToolSpec { id: cmd::IDMB_ELLIPSETOOL, name: "Ellipse" },
        PaintToolSpec { id: cmd::IDMB_RNDRECTTOOL, name: "Rounded Rectangle" },
    ];

    /// Exact 28-color default palette from `mspaint/colorsrc.cpp` lines 65-93
    /// (top row 14 colors, bottom row 14 colors).
    pub const PALETTE_28: [(u8, u8, u8); 28] = [
        // Top row (14 colors)
        (0, 0, 0),       // Black
        (128, 128, 128), // Dark Gray
        (128, 0, 0),     // Dark Red
        (128, 128, 0),   // Pea Green
        (0, 128, 0),     // Dark Green
        (0, 128, 128),   // Slate
        (0, 0, 128),     // Dark Blue
        (128, 0, 128),   // Lavender
        (128, 128, 64),
        (0, 64, 64),
        (0, 128, 255),
        (0, 64, 128),
        (128, 0, 255),
        (128, 64, 0),
        // Bottom row (14 colors)
        (255, 255, 255), // White
        (192, 192, 192), // Light Gray
        (255, 0, 0),     // Bright Red
        (255, 255, 0),   // Yellow
        (0, 255, 0),     // Bright Green
        (0, 255, 255),   // Cyan
        (0, 0, 255),     // Bright Blue
        (255, 0, 255),   // Magenta
        (255, 255, 128),
        (0, 255, 128),
        (128, 255, 255),
        (128, 128, 255),
        (255, 0, 128),
        (255, 128, 64),
    ];

    const FILE_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_FILE_NEW, "&New", "Ctrl+N"),
        MenuItemSpec::cmd(cmd::ID_FILE_OPEN, "&Open...", "Ctrl+O"),
        MenuItemSpec::cmd(cmd::ID_FILE_SAVE, "&Save", "Ctrl+S"),
        MenuItemSpec::cmd(cmd::ID_FILE_SAVE_AS, "Save &As...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_FILE_SCAN_NEW, "From Scanner or &Camera...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_FILE_PRINT_PREVIEW, "Print Pre&view", ""),
        MenuItemSpec::cmd(cmd::ID_FILE_PAGE_SETUP, "Page Set&up...", ""),
        MenuItemSpec::cmd(cmd::ID_FILE_PRINT, "&Print...", "Ctrl+P"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_FILE_SEND, "S&end...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(
            cmd::ID_FILE_SETASWALLPAPER_T,
            "Set As &Background (Tiled)",
            "",
        ),
        MenuItemSpec::cmd(
            cmd::ID_FILE_SETASWALLPAPER_C,
            "Set As Bac&kground (Centered)",
            "",
        ),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd_grayed(cmd::ID_FILE_MRU_FILE1, "Recent File", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_APP_EXIT, "E&xit", "Alt+F4"),
    ];

    const EDIT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_EDIT_UNDO, "&Undo", "Ctrl+Z"),
        MenuItemSpec::cmd(cmd::ID_EDIT_REDO, "&Repeat", "Ctrl+Y"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_EDIT_CUT, "Cu&t", "Ctrl+X"),
        MenuItemSpec::cmd(cmd::ID_EDIT_COPY, "&Copy", "Ctrl+C"),
        MenuItemSpec::cmd(cmd::ID_EDIT_PASTE, "&Paste", "Ctrl+V"),
        MenuItemSpec::cmd(cmd::ID_EDIT_CLEAR, "C&lear Selection", "Del"),
        MenuItemSpec::cmd(cmd::ID_EDIT_SELECT_ALL, "Select &All", "Ctrl+A"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_EDIT_COPY_TO, "C&opy To...", ""),
        MenuItemSpec::cmd(cmd::ID_EDIT_PASTE_FROM, "Paste &From...", ""),
    ];

    const ZOOM_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_VIEW_ZOOM_100, "&Normal Size", "Ctrl+PgUp"),
        MenuItemSpec::cmd(cmd::ID_VIEW_ZOOM_400, "&Large Size", "Ctrl+PgDn"),
        MenuItemSpec::cmd(cmd::ID_VIEW_ZOOM, "C&ustom...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_VIEW_GRID, "Show &Grid", "Ctrl+G"),
        MenuItemSpec::cmd(cmd::ID_VIEW_THUMBNAIL, "Show T&humbnail", ""),
    ];

    const VIEW_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd_checked(cmd::ID_VIEW_TOOL_BOX, "&Tool Box", "Ctrl+T"),
        MenuItemSpec::cmd_checked(cmd::ID_VIEW_COLOR_BOX, "&Color Box", "Ctrl+L"),
        MenuItemSpec::cmd_checked(cmd::ID_VIEW_STATUS_BAR, "&Status Bar", ""),
        MenuItemSpec::cmd(cmd::ID_VIEW_TEXT_TOOLBAR, "T&ext Toolbar", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::popup(0, "&Zoom", ZOOM_ITEMS),
        MenuItemSpec::cmd(cmd::ID_VIEW_VIEW_PICTURE, "&View Bitmap", "Ctrl+F"),
    ];

    const IMAGE_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_IMAGE_FLIP_ROTATE, "&Flip/Rotate...", "Ctrl+R"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_STRETCH_SKEW, "&Stretch/Skew...", "Ctrl+W"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_INVERT_COLORS, "&Invert Colors", "Ctrl+I"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_ATTRIBUTES, "&Attributes...", "Ctrl+E"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_CLEAR_IMAGE, "&Clear Image", "Ctrl+Shft+N"),
        MenuItemSpec::cmd_checked(cmd::IDM_TGLOPAQUE, "&Draw Opaque", ""),
    ];

    const COLORS_ITEMS: &[MenuItemSpec] =
        &[MenuItemSpec::cmd(cmd::IDM_EDITCOLORS, "&Edit Colors...", "")];

    const HELP_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_HELP, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_APP_ABOUT, "&About Paint", ""),
    ];

    const TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(0, "&File", FILE_ITEMS),
        MenuItemSpec::popup(0, "&Edit", EDIT_ITEMS),
        MenuItemSpec::popup(0, "&View", VIEW_ITEMS),
        MenuItemSpec::popup(0, "&Image", IMAGE_ITEMS),
        MenuItemSpec::popup(0, "&Colors", COLORS_ITEMS),
        MenuItemSpec::popup(0, "&Help", HELP_ITEMS),
    ];

    pub const MAIN_MENU: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::ID_MAINFRAME,
        name: "ID_MAINFRAME",
        menus: TOP_MENUS,
    };

    /// Exact `ID_MAINFRAME ACCELERATORS` table from `mspaint.rc`.
    pub const MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(b'A' as u16, cmd::ID_EDIT_SELECT_ALL, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'C' as u16, cmd::ID_EDIT_COPY, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'E' as u16, cmd::ID_IMAGE_ATTRIBUTES, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'F' as u16, cmd::ID_VIEW_VIEW_PICTURE, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'G' as u16, cmd::ID_VIEW_GRID, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'I' as u16, cmd::ID_IMAGE_INVERT_COLORS, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'L' as u16, cmd::ID_VIEW_COLOR_BOX, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'N' as u16, cmd::ID_FILE_NEW, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(
            b'N' as u16,
            cmd::ID_IMAGE_CLEAR_IMAGE,
            VIRTKEY | SHIFT | CONTROL | NOINVERT,
        ),
        AcceleratorEntry::new(b'O' as u16, cmd::ID_FILE_OPEN, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'P' as u16, cmd::ID_FILE_PRINT, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'R' as u16, cmd::ID_IMAGE_FLIP_ROTATE, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'S' as u16, cmd::ID_FILE_SAVE, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'T' as u16, cmd::ID_VIEW_TOOL_BOX, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'V' as u16, cmd::ID_EDIT_PASTE, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_ADD, cmd::IDMX_LARGERBRUSH, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_BACK, cmd::ID_EDIT_UNDO, VIRTKEY | ALT | NOINVERT),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::ID_EDIT_CLEAR, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::ID_EDIT_CUT, VIRTKEY | SHIFT | NOINVERT),
        AcceleratorEntry::new(vk::VK_ESCAPE, cmd::ID_ESCAPE, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(b'Y' as u16, cmd::ID_EDIT_REDO, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::ID_EDIT_COPY, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::ID_EDIT_PASTE, VIRTKEY | SHIFT | NOINVERT),
        AcceleratorEntry::new(vk::VK_NEXT, cmd::ID_VIEW_ZOOM_400, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_PRIOR, cmd::ID_VIEW_ZOOM_100, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(vk::VK_SUBTRACT, cmd::IDMX_SMALLERBRUSH, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'W' as u16, cmd::ID_IMAGE_STRETCH_SKEW, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'X' as u16, cmd::ID_EDIT_CUT, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'Z' as u16, cmd::ID_EDIT_UNDO, VIRTKEY | CONTROL | NOINVERT),
    ];

    /// Interactive NT 5.1 Paint menu, toolbox, and canvas-chrome state.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct PaintState {
        pub active_tool_id: u16,
        pub foreground_rgb: (u8, u8, u8),
        pub background_rgb: (u8, u8, u8),
        pub show_tool_box: bool,
        pub show_color_box: bool,
        pub show_status_bar: bool,
        pub show_text_toolbar: bool,
        pub show_grid: bool,
        pub show_thumbnail: bool,
        pub draw_opaque: bool,
        pub zoom_percent: u16,
        pub brush_size: u8,
        pub invert_count: u32,
        pub clear_count: u32,
    }

    impl Default for PaintState {
        fn default() -> Self {
            Self {
                active_tool_id: cmd::IDMB_PENCILTOOL,
                foreground_rgb: PALETTE_28[0],  // Black
                background_rgb: PALETTE_28[14], // White
                show_tool_box: true,
                show_color_box: true,
                show_status_bar: true,
                show_text_toolbar: false,
                show_grid: false,
                show_thumbnail: false,
                draw_opaque: true,
                zoom_percent: 100,
                brush_size: 2,
                invert_count: 0,
                clear_count: 0,
            }
        }
    }

    impl PaintState {
        pub fn dispatch_command(&mut self, command_id: u16) -> bool {
            if TOOLBOX_16.iter().any(|t| t.id == command_id) {
                self.active_tool_id = command_id;
                return true;
            }
            match command_id {
                cmd::ID_VIEW_TOOL_BOX => {
                    self.show_tool_box = !self.show_tool_box;
                    true
                }
                cmd::ID_VIEW_COLOR_BOX => {
                    self.show_color_box = !self.show_color_box;
                    true
                }
                cmd::ID_VIEW_STATUS_BAR => {
                    self.show_status_bar = !self.show_status_bar;
                    true
                }
                cmd::ID_VIEW_TEXT_TOOLBAR => {
                    self.show_text_toolbar = !self.show_text_toolbar;
                    true
                }
                cmd::ID_VIEW_ZOOM_100 => {
                    self.zoom_percent = 100;
                    true
                }
                cmd::ID_VIEW_ZOOM_400 => {
                    self.zoom_percent = 400;
                    true
                }
                cmd::ID_VIEW_GRID => {
                    self.show_grid = !self.show_grid;
                    true
                }
                cmd::ID_VIEW_THUMBNAIL => {
                    self.show_thumbnail = !self.show_thumbnail;
                    true
                }
                cmd::IDM_TGLOPAQUE => {
                    self.draw_opaque = !self.draw_opaque;
                    true
                }
                cmd::IDMX_LARGERBRUSH => {
                    self.brush_size = self.brush_size.saturating_add(1).min(12);
                    true
                }
                cmd::IDMX_SMALLERBRUSH => {
                    self.brush_size = self.brush_size.saturating_sub(1).max(1);
                    true
                }
                cmd::ID_IMAGE_INVERT_COLORS => {
                    self.invert_count = self.invert_count.saturating_add(1);
                    true
                }
                cmd::ID_IMAGE_CLEAR_IMAGE => {
                    self.clear_count = self.clear_count.saturating_add(1);
                    true
                }
                cmd::ID_FILE_NEW
                | cmd::ID_FILE_OPEN
                | cmd::ID_FILE_SAVE
                | cmd::ID_FILE_SAVE_AS
                | cmd::ID_FILE_PRINT
                | cmd::ID_APP_EXIT
                | cmd::ID_EDIT_UNDO
                | cmd::ID_EDIT_REDO
                | cmd::ID_EDIT_CUT
                | cmd::ID_EDIT_COPY
                | cmd::ID_EDIT_PASTE
                | cmd::ID_EDIT_CLEAR
                | cmd::ID_EDIT_SELECT_ALL
                | cmd::ID_IMAGE_FLIP_ROTATE
                | cmd::ID_IMAGE_STRETCH_SKEW
                | cmd::ID_IMAGE_ATTRIBUTES
                | cmd::IDM_EDITCOLORS
                | cmd::ID_HELP
                | cmd::ID_APP_ABOUT => true,
                _ => false,
            }
        }
    }
}

// =============================================================================
// 5. REGISTRY EDITOR (base/fs/utils/regedit/regedit.rc, regresid.h)
// =============================================================================

pub mod regedit {
    use super::*;
    use accel_flags::*;

    pub mod cmd {
        // Menu resource IDs (regresid.h lines 180-184)
        pub const IDM_REGEDIT: u16 = 103;
        pub const IDM_KEY_CONTEXT: u16 = 104;
        pub const IDM_VALUE_CONTEXT: u16 = 105;

        // Popup menu IDs (regresid.h lines 207-212)
        pub const IDMP_REGISTRY: u16 = 0x0200;
        pub const IDMP_EDIT: u16 = 0x0201;
        pub const IDMP_VIEW: u16 = 0x0202;
        pub const IDMP_HELP: u16 = 0x0203;
        pub const IDMP_NEW: u16 = 0x0204;
        pub const IDMP_FAVORITES: u16 = 0x0205;

        // Main menu command IDs (regresid.h lines 223-254)
        pub const ID_CYCLEFOCUS: u16 = 0x0280;
        pub const ID_REFRESH: u16 = 0x0288;
        pub const ID_CONNECT: u16 = 0x0291;
        pub const ID_IMPORTREGFILE: u16 = 0x0292;
        pub const ID_EXPORTREGFILE: u16 = 0x0293;
        pub const ID_PRINT: u16 = 0x0294;
        pub const ID_EXIT: u16 = 0x0295;
        pub const ID_FIND: u16 = 0x0296;
        pub const ID_NEWKEY: u16 = 0x0297;
        pub const ID_NEWSTRINGVALUE: u16 = 0x0298;
        pub const ID_NEWBINARYVALUE: u16 = 0x0299;
        pub const ID_ABOUT: u16 = 0x029B;
        pub const ID_STATUSBAR: u16 = 0x029C;
        pub const ID_SPLIT: u16 = 0x029E;
        pub const ID_FINDNEXT: u16 = 0x029F;
        pub const ID_HELPTOPICS: u16 = 0x02A0;
        pub const ID_NETSEPARATOR: u16 = 0x02A1;
        pub const ID_NEWDWORDVALUE: u16 = 0x02A2;
        pub const ID_COPYKEYNAME: u16 = 0x02A3;
        pub const ID_NEWMULTSZVALUE: u16 = 0x02A4;
        pub const ID_NEWEXPSZVALUE: u16 = 0x02A5;
        pub const ID_PERMISSIONS: u16 = 0x02A6;
        pub const ID_DISPLAYBINARY: u16 = 0x02A7;
        pub const ID_LOADHIVE: u16 = 0x02A8;
        pub const ID_UNLOADHIVE: u16 = 0x02A9;

        // Dual and context menu items (regresid.h lines 264-288)
        pub const ID_DISCONNECT: u16 = 0x0300;
        pub const ID_CONTEXTMENU: u16 = 0x0380;
        pub const ID_MODIFY: u16 = 0x0390;
        pub const ID_DELETE: u16 = 0x0391;
        pub const ID_RENAME: u16 = 0x0392;
        pub const ID_TOGGLE: u16 = 0x0393;
        pub const ID_MODIFYBINARY: u16 = 0x0395;
        pub const ID_REMOVEFAVORITE: u16 = 0x0500;
        pub const ID_ADDTOFAVORITES: u16 = 0x0501;
    }

    const FILE_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_IMPORTREGFILE, "&Import...", ""),
        MenuItemSpec::cmd(cmd::ID_EXPORTREGFILE, "&Export...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_LOADHIVE, "&Load Hive...", ""),
        MenuItemSpec::cmd(cmd::ID_UNLOADHIVE, "&Unload Hive...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_CONNECT, "&Connect Network Registry...", ""),
        MenuItemSpec::cmd(cmd::ID_DISCONNECT, "&Disconnect Network Registry...", ""),
        MenuItemSpec::sep_with_id(cmd::ID_NETSEPARATOR),
        MenuItemSpec::cmd(cmd::ID_PRINT, "&Print...", "Ctrl+P"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_EXIT, "E&xit", ""),
    ];

    const NEW_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_NEWKEY, "&Key", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_NEWSTRINGVALUE, "&String Value", ""),
        MenuItemSpec::cmd(cmd::ID_NEWBINARYVALUE, "&Binary Value", ""),
        MenuItemSpec::cmd(cmd::ID_NEWDWORDVALUE, "&DWORD Value", ""),
        MenuItemSpec::cmd(cmd::ID_NEWMULTSZVALUE, "&Multi-String Value", ""),
        MenuItemSpec::cmd(cmd::ID_NEWEXPSZVALUE, "&Expandable String Value", ""),
    ];

    const EDIT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(cmd::IDMP_NEW, "&New", NEW_ITEMS),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_PERMISSIONS, "&Permissions...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_DELETE, "&Delete", "Del"),
        MenuItemSpec::cmd(cmd::ID_RENAME, "&Rename", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_COPYKEYNAME, "&Copy Key Name", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_FIND, "&Find...", "Ctrl+F"),
        MenuItemSpec::cmd(cmd::ID_FINDNEXT, "Find Ne&xt", "F3"),
    ];

    const VIEW_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd_checked(cmd::ID_STATUSBAR, "Status &Bar", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_SPLIT, "Sp&lit", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_DISPLAYBINARY, "&Display Binary Data", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_REFRESH, "&Refresh", "F5"),
    ];

    const FAVORITES_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_ADDTOFAVORITES, "&Add to Favorites", ""),
        MenuItemSpec::cmd(cmd::ID_REMOVEFAVORITE, "&Remove Favorite", ""),
    ];

    const HELP_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_HELPTOPICS, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_ABOUT, "&About Registry Editor", ""),
    ];

    const TOP_MENUS: &[MenuItemSpec] = &[
        MenuItemSpec::popup(cmd::IDMP_REGISTRY, "&File", FILE_ITEMS),
        MenuItemSpec::popup(cmd::IDMP_EDIT, "&Edit", EDIT_ITEMS),
        MenuItemSpec::popup(cmd::IDMP_VIEW, "&View", VIEW_ITEMS),
        MenuItemSpec::popup(cmd::IDMP_FAVORITES, "F&avorites", FAVORITES_ITEMS),
        MenuItemSpec::popup(cmd::IDMP_HELP, "&Help", HELP_ITEMS),
    ];

    pub const MAIN_MENU: MenuBarSpec = MenuBarSpec {
        resource_id: cmd::IDM_REGEDIT,
        name: "IDM_REGEDIT",
        menus: TOP_MENUS,
    };

    pub const VALUE_CONTEXT_ITEMS: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_MODIFY, "&Modify", ""),
        MenuItemSpec::cmd(cmd::ID_MODIFYBINARY, "Modify &Binary Data", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_DELETE, "&Delete", ""),
        MenuItemSpec::cmd(cmd::ID_RENAME, "&Rename", ""),
    ];

    /// Exact `IDACCEL_REGEDIT` table from `regedit.rc` lines 618-631.
    pub const MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(vk::VK_TAB, cmd::ID_CYCLEFOCUS, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_TAB, cmd::ID_CYCLEFOCUS, VIRTKEY | SHIFT | NOINVERT),
        AcceleratorEntry::new(vk::VK_F1, cmd::ID_HELPTOPICS, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_F2, cmd::ID_RENAME, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_F3, cmd::ID_FINDNEXT, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_F5, cmd::ID_REFRESH, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_F6, cmd::ID_CYCLEFOCUS, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(vk::VK_F10, cmd::ID_CONTEXTMENU, VIRTKEY | SHIFT | NOINVERT),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::ID_DELETE, VIRTKEY | NOINVERT),
        AcceleratorEntry::new(b'F' as u16, cmd::ID_FIND, VIRTKEY | CONTROL | NOINVERT),
        AcceleratorEntry::new(b'P' as u16, cmd::ID_PRINT, VIRTKEY | CONTROL | NOINVERT),
    ];

    /// Five standard root hives displayed under `My Computer` in NT 5.1 Regedit.
    pub const ROOT_HIVES: &[&str] = &[
        "HKEY_CLASSES_ROOT",
        "HKEY_CURRENT_USER",
        "HKEY_LOCAL_MACHINE",
        "HKEY_USERS",
        "HKEY_CURRENT_CONFIG",
    ];

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum FocusPane {
        KeyTree,
        ValueList,
    }

    /// Interactive NT 5.1 Registry Editor state.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct RegeditState {
        pub selected_key_path: String,
        pub status_bar_visible: bool,
        pub focus_pane: FocusPane,
        pub copied_key_name: Option<String>,
        pub favorites: Vec<(String, String)>,
        pub refresh_count: u32,
        pub exit_requested: bool,
    }

    impl Default for RegeditState {
        fn default() -> Self {
            Self {
                selected_key_path: "My Computer".to_string(),
                status_bar_visible: true,
                focus_pane: FocusPane::KeyTree,
                copied_key_name: None,
                favorites: Vec::new(),
                refresh_count: 0,
                exit_requested: false,
            }
        }
    }

    impl RegeditState {
        pub fn dispatch_command(&mut self, command_id: u16) -> bool {
            match command_id {
                cmd::ID_STATUSBAR => {
                    self.status_bar_visible = !self.status_bar_visible;
                    true
                }
                cmd::ID_CYCLEFOCUS => {
                    self.focus_pane = match self.focus_pane {
                        FocusPane::KeyTree => FocusPane::ValueList,
                        FocusPane::ValueList => FocusPane::KeyTree,
                    };
                    true
                }
                cmd::ID_COPYKEYNAME => {
                    self.copied_key_name = Some(self.selected_key_path.clone());
                    true
                }
                cmd::ID_REFRESH => {
                    self.refresh_count = self.refresh_count.saturating_add(1);
                    true
                }
                cmd::ID_EXIT => {
                    self.exit_requested = true;
                    true
                }
                cmd::ID_IMPORTREGFILE
                | cmd::ID_EXPORTREGFILE
                | cmd::ID_LOADHIVE
                | cmd::ID_UNLOADHIVE
                | cmd::ID_CONNECT
                | cmd::ID_DISCONNECT
                | cmd::ID_PRINT
                | cmd::ID_NEWKEY
                | cmd::ID_NEWSTRINGVALUE
                | cmd::ID_NEWBINARYVALUE
                | cmd::ID_NEWDWORDVALUE
                | cmd::ID_NEWMULTSZVALUE
                | cmd::ID_NEWEXPSZVALUE
                | cmd::ID_PERMISSIONS
                | cmd::ID_DELETE
                | cmd::ID_RENAME
                | cmd::ID_FIND
                | cmd::ID_FINDNEXT
                | cmd::ID_SPLIT
                | cmd::ID_DISPLAYBINARY
                | cmd::ID_ADDTOFAVORITES
                | cmd::ID_REMOVEFAVORITE
                | cmd::ID_HELPTOPICS
                | cmd::ID_ABOUT => true,
                _ => false,
            }
        }
    }
}

// =============================================================================
// 6. CONTROL PANEL (shell/shell32/shell32.rc, shell/shell32/selfreg.inx)
// =============================================================================

pub mod control_panel {
    use super::*;

    /// Exact NT 5.1 XP Control Panel category IDs from `shell/shell32/selfreg.inx`
    /// lines 793-802.
    pub mod xp_cat {
        pub const OTHER: u32 = 0x0000_0000;
        pub const APPEARANCE_AND_THEMES: u32 = 0x0000_0001;
        pub const PRINTERS_AND_OTHER_HARDWARE: u32 = 0x0000_0002;
        pub const NETWORK_AND_INTERNET: u32 = 0x0000_0003;
        pub const SOUNDS_SPEECH_AND_AUDIO: u32 = 0x0000_0004;
        pub const PERFORMANCE_AND_MAINTENANCE: u32 = 0x0000_0005;
        pub const DATE_TIME_LANGUAGE_REGIONAL: u32 = 0x0000_0006;
        pub const ACCESSIBILITY_OPTIONS: u32 = 0x0000_0007;
        pub const ADD_OR_REMOVE_PROGRAMS: u32 = 0x0000_0008;
        pub const USER_ACCOUNTS: u32 = 0x0000_0009;
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct ControlPanelCategorySpec {
        pub id: u32,
        pub title: &'static str,
        pub infotip: &'static str,
    }

    /// Exact NT 5.1 Control Panel categories from `shell/shell32/shell32.rc`
    /// lines 3280-3300 (`IDS_CPCAT_*_TITLE` and `IDS_CPCAT_*_INFOTIP`).
    pub const XP_CATEGORIES: &[ControlPanelCategorySpec] = &[
        ControlPanelCategorySpec {
            id: xp_cat::APPEARANCE_AND_THEMES,
            title: "Appearance and Themes",
            infotip: "Change the appearance of desktop items, apply a theme or screen saver to your computer, or customize the Start menu and taskbar.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::NETWORK_AND_INTERNET,
            title: "Network and Internet Connections",
            infotip: "Connect to the Internet, create a home or small office network, configure network settings to work from home, or change modem, phone, and Internet settings.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::ADD_OR_REMOVE_PROGRAMS,
            title: "Add or Remove Programs",
            infotip: "Install or remove programs and Windows components.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::SOUNDS_SPEECH_AND_AUDIO,
            title: "Sounds, Speech, and Audio Devices",
            infotip: "Change the entire sound scheme or individual sounds made by your computer, or configure the settings for your speakers and recording devices.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::PERFORMANCE_AND_MAINTENANCE,
            title: "Performance and Maintenance",
            infotip: "Schedule regular maintenance checks, increase space on your hard disk, or configure energy-saving settings.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
            title: "Printers and Other Hardware",
            infotip: "Change the settings for your printer, keyboard, mouse, camera, and other hardware.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::USER_ACCOUNTS,
            title: "User Accounts",
            infotip: "Change user account settings, passwords, and pictures.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::DATE_TIME_LANGUAGE_REGIONAL,
            title: "Date, Time, Language, and Regional Options",
            infotip: "Change the date, time, and time zone for your computer, the language to use, and the way numbers, currencies, dates, and times are displayed.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::ACCESSIBILITY_OPTIONS,
            title: "Accessibility Options",
            infotip: "Adjust your computer settings for vision, hearing, and mobility.",
        },
        ControlPanelCategorySpec {
            id: xp_cat::OTHER,
            title: "Other Control Panel Options",
            infotip: "Change settings for other Control Panel items.",
        },
    ];

    /// Windows 7 Control Panel 8 top-level categories.
    pub const WIN7_CATEGORIES: &[&str] = &[
        "System and Security",
        "Network and Internet",
        "Hardware and Sound",
        "Programs",
        "User Accounts and Family Safety",
        "Appearance and Personalization",
        "Clock, Language, and Region",
        "Ease of Access",
    ];

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct ControlPanelAppletSpec {
        pub module: &'static str,
        pub title: &'static str,
        pub xp_category_id: u32,
    }

    /// Standard NT 5.1 Control Panel applets mapped to their exact `selfreg.inx`
    /// category IDs (`shell/shell32/selfreg.inx` lines 808-833).
    pub const XP_APPLETS: &[ControlPanelAppletSpec] = &[
        ControlPanelAppletSpec {
            module: "access.cpl",
            title: "Accessibility Options",
            xp_category_id: xp_cat::ACCESSIBILITY_OPTIONS,
        },
        ControlPanelAppletSpec {
            module: "hdwwiz.cpl",
            title: "Add Hardware",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "appwiz.cpl",
            title: "Add or Remove Programs",
            xp_category_id: xp_cat::ADD_OR_REMOVE_PROGRAMS,
        },
        ControlPanelAppletSpec {
            module: "timedate.cpl",
            title: "Date and Time",
            xp_category_id: xp_cat::DATE_TIME_LANGUAGE_REGIONAL,
        },
        ControlPanelAppletSpec {
            module: "desk.cpl",
            title: "Display",
            xp_category_id: xp_cat::APPEARANCE_AND_THEMES,
        },
        ControlPanelAppletSpec {
            module: "shell32.dll",
            title: "Folder Options",
            xp_category_id: xp_cat::APPEARANCE_AND_THEMES,
        },
        ControlPanelAppletSpec {
            module: "shell32.dll",
            title: "Fonts",
            xp_category_id: xp_cat::APPEARANCE_AND_THEMES,
        },
        ControlPanelAppletSpec {
            module: "joy.cpl",
            title: "Game Controllers",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "inetcpl.cpl",
            title: "Internet Options",
            xp_category_id: xp_cat::NETWORK_AND_INTERNET,
        },
        ControlPanelAppletSpec {
            module: "main.cpl",
            title: "Keyboard",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "main.cpl",
            title: "Mouse",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "ncpa.cpl",
            title: "Network Connections",
            xp_category_id: xp_cat::NETWORK_AND_INTERNET,
        },
        ControlPanelAppletSpec {
            module: "telephon.cpl",
            title: "Phone and Modem Options",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "powercfg.cpl",
            title: "Power Options",
            xp_category_id: xp_cat::PERFORMANCE_AND_MAINTENANCE,
        },
        ControlPanelAppletSpec {
            module: "shell32.dll",
            title: "Printers and Faxes",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "intl.cpl",
            title: "Regional and Language Options",
            xp_category_id: xp_cat::DATE_TIME_LANGUAGE_REGIONAL,
        },
        ControlPanelAppletSpec {
            module: "sticpl.cpl",
            title: "Scanners and Cameras",
            xp_category_id: xp_cat::PRINTERS_AND_OTHER_HARDWARE,
        },
        ControlPanelAppletSpec {
            module: "mstask.dll",
            title: "Scheduled Tasks",
            xp_category_id: xp_cat::PERFORMANCE_AND_MAINTENANCE,
        },
        ControlPanelAppletSpec {
            module: "mmsys.cpl",
            title: "Sounds and Audio Devices",
            xp_category_id: xp_cat::SOUNDS_SPEECH_AND_AUDIO,
        },
        ControlPanelAppletSpec {
            module: "sysdm.cpl",
            title: "System",
            xp_category_id: xp_cat::PERFORMANCE_AND_MAINTENANCE,
        },
        ControlPanelAppletSpec {
            module: "shell32.dll",
            title: "Taskbar and Start Menu",
            xp_category_id: xp_cat::APPEARANCE_AND_THEMES,
        },
        ControlPanelAppletSpec {
            module: "nusrmgr.cpl",
            title: "User Accounts",
            xp_category_id: xp_cat::USER_ACCOUNTS,
        },
    ];

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ControlPanelViewMode {
        Category,
        Classic,
    }

    pub fn applets_in_xp_category(category_id: u32) -> Vec<&'static ControlPanelAppletSpec> {
        XP_APPLETS
            .iter()
            .filter(|a| a.xp_category_id == category_id)
            .collect()
    }
}

// =============================================================================
// UNIT TESTS
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notepad_menu_and_accelerators_match_nt51() {
        let top_labels: Vec<String> = notepad::MAIN_MENU
            .menus
            .iter()
            .map(|m| strip_mnemonic(m.label))
            .collect();
        assert_eq!(top_labels, ["File", "Edit", "Format", "View", "Help"]);

        // Verify exact accelerators from notepad.rc MainAcc
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'N' as u16, true, false, false),
            Some(notepad::cmd::M_NEW)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'O' as u16, true, false, false),
            Some(notepad::cmd::M_OPEN)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'S' as u16, true, false, false),
            Some(notepad::cmd::M_SAVE)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'P' as u16, true, false, false),
            Some(notepad::cmd::M_PRINT)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'Z' as u16, true, false, false),
            Some(notepad::cmd::M_UNDO)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'X' as u16, true, false, false),
            Some(notepad::cmd::M_CUT)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'C' as u16, true, false, false),
            Some(notepad::cmd::M_COPY)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'V' as u16, true, false, false),
            Some(notepad::cmd::M_PASTE)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'F' as u16, true, false, false),
            Some(notepad::cmd::M_FIND)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, vk::VK_F3, false, false, false),
            Some(notepad::cmd::M_FINDNEXT)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'H' as u16, true, false, false),
            Some(notepad::cmd::M_REPLACE)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'G' as u16, true, false, false),
            Some(notepad::cmd::M_GOTO)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, b'A' as u16, true, false, false),
            Some(notepad::cmd::M_SELECTALL)
        );
        assert_eq!(
            translate_accelerator(notepad::MAIN_ACCEL, vk::VK_F5, false, false, false),
            Some(notepad::cmd::M_DATETIME)
        );

        // Verify Word Wrap disables Status Bar and Go To, and restores Status Bar on unwrap
        let mut np = notepad::NotepadState::default();
        assert_eq!(np.window_title(), "Untitled - Notepad");
        assert_eq!(np.status_bar_text(), "   Ln 1, Col 1  ");

        assert_eq!(
            np.dispatch_command(notepad::cmd::M_STATUSBAR),
            notepad::NotepadAction::StatusBarToggled(true)
        );
        assert!(np.status_bar_visible);

        assert_eq!(
            np.dispatch_command(notepad::cmd::M_WW),
            notepad::NotepadAction::WordWrapToggled {
                word_wrap: true,
                status_bar_visible: false,
                status_bar_enabled: false,
            }
        );
        assert_eq!(
            np.dispatch_command(notepad::cmd::M_STATUSBAR),
            notepad::NotepadAction::StatusBarDisabledByWordWrap
        );
        assert_eq!(
            np.dispatch_command(notepad::cmd::M_GOTO),
            notepad::NotepadAction::GotoDisabledByWordWrap
        );

        assert_eq!(
            np.dispatch_command(notepad::cmd::M_WW),
            notepad::NotepadAction::WordWrapToggled {
                word_wrap: false,
                status_bar_visible: true,
                status_bar_enabled: true,
            }
        );
    }

    #[test]
    fn taskmgr_tabs_menus_status_bar_and_accelerators_match_nt51() {
        let tab_titles: Vec<&str> = taskmgr::TaskMgrTab::ALL.iter().map(|t| t.title()).collect();
        assert_eq!(
            tab_titles,
            ["Applications", "Processes", "Performance", "Networking", "Users"]
        );

        let app_menus: Vec<String> = taskmgr::MENU_APPLICATIONS
            .menus
            .iter()
            .map(|m| strip_mnemonic(m.label))
            .collect();
        assert_eq!(
            app_menus,
            ["File", "Options", "View", "Windows", "Shut Down", "Help"]
        );

        assert!(find_menu_item(taskmgr::MENU_PERFORMANCE.menus, taskmgr::cmd::IDM_ALLCPUS).is_some());
        assert!(find_menu_item(taskmgr::MENU_PERFORMANCE.menus, taskmgr::cmd::IDM_MULTIGRAPH).is_some());
        assert!(find_menu_item(taskmgr::MENU_PERFORMANCE.menus, taskmgr::cmd::IDM_KERNELTIMES).is_some());

        assert_eq!(
            translate_accelerator(taskmgr::MAIN_ACCEL, vk::VK_F5, false, false, false),
            Some(taskmgr::cmd::IDM_REFRESH)
        );
        assert_eq!(
            translate_accelerator(taskmgr::MAIN_ACCEL, vk::VK_TAB, true, false, false),
            Some(taskmgr::cmd::IDC_NEXTTAB)
        );
        assert_eq!(
            translate_accelerator(taskmgr::MAIN_ACCEL, vk::VK_TAB, true, true, false),
            Some(taskmgr::cmd::IDC_PREVTAB)
        );

        let mut tm = taskmgr::TaskMgrState::default();
        assert!(tm.dispatch_command(taskmgr::cmd::IDM_ALWAYSONTOP));
        assert!(tm.always_on_top);
        assert!(tm.dispatch_command(taskmgr::cmd::IDM_HIGH));
        assert_eq!(tm.update_speed.interval_ms(), 500);
        assert!(tm.dispatch_command(taskmgr::cmd::IDM_PAUSED));
        assert_eq!(tm.update_speed.interval_ms(), 0);
        assert!(tm.dispatch_command(taskmgr::cmd::IDM_REFRESH));
        assert_eq!(tm.refresh_count, 1);
        assert!(tm.dispatch_command(taskmgr::cmd::IDC_NEXTTAB));
        assert_eq!(tm.active_tab, taskmgr::TaskMgrTab::Processes);

        tm.process_count = 31;
        tm.cpu_usage_percent = 14;
        tm.commit_charge_kb = 204_800;
        tm.commit_limit_kb = 1_048_576;
        assert_eq!(
            tm.status_bar_summary(),
            "Processes: 31 | CPU Usage: 14% | Commit Charge: 204800K / 1048576K"
        );
    }

    #[test]
    fn calc_menus_buttons_colors_and_modes_match_nt51() {
        let std_menus: Vec<String> = calc::MENU_STANDARD
            .menus
            .iter()
            .map(|m| strip_mnemonic(m.label))
            .collect();
        assert_eq!(std_menus, ["Edit", "View", "Help"]);
        assert_eq!(calc::STANDARD_BUTTONS.len(), 27);

        let eq_btn = calc::STANDARD_BUTTONS
            .iter()
            .find(|b| b.id == calc::cmd::IDC_EQU)
            .expect("equals button");
        assert_eq!(eq_btn.text_rgb, calc::COLOR_RED);

        let rec_btn = calc::STANDARD_BUTTONS
            .iter()
            .find(|b| b.id == calc::cmd::IDC_REC)
            .expect("1/x button");
        assert_eq!(rec_btn.text_rgb, calc::COLOR_BLUE);

        assert_eq!(
            translate_accelerator(calc::MAIN_ACCEL, b'C' as u16, true, false, false),
            Some(calc::cmd::IDM_COPY)
        );
        assert_eq!(
            translate_accelerator(calc::MAIN_ACCEL, b'V' as u16, true, false, false),
            Some(calc::cmd::IDM_PASTE)
        );
        assert_eq!(
            translate_accelerator(calc::MAIN_ACCEL, vk::VK_F5, false, false, false),
            Some(calc::cmd::IDM_HEX)
        );

        let mut c = calc::CalcState::default();
        assert_eq!(c.active_menu().resource_id, calc::cmd::IDM_CALCMENU);
        assert!(c.dispatch_command(calc::cmd::IDM_SC));
        assert_eq!(c.active_menu().resource_id, calc::cmd::IDM_DECCALCMENU);
        assert!(c.dispatch_command(calc::cmd::IDM_HEX));
        assert_eq!(c.active_menu().resource_id, calc::cmd::IDM_HEXCALCMENU);
        assert!(c.dispatch_command(calc::cmd::IDM_DEG)); // F2 in Hex selects Dword
        assert_eq!(c.word_width, calc::WordWidth::Dword);
        assert!(c.dispatch_command(calc::cmd::IDM_USE_SEPARATOR));
        assert!(c.digit_grouping);
    }

    #[test]
    fn paint_menus_toolbox_palette_and_accelerators_match_nt51() {
        let top_labels: Vec<String> = paint::MAIN_MENU
            .menus
            .iter()
            .map(|m| strip_mnemonic(m.label))
            .collect();
        assert_eq!(
            top_labels,
            ["File", "Edit", "View", "Image", "Colors", "Help"]
        );
        assert_eq!(paint::TOOLBOX_16.len(), 16);
        assert_eq!(paint::TOOLBOX_16[0].id, paint::cmd::IDMB_PICKRGNTOOL);
        assert_eq!(paint::TOOLBOX_16[15].id, paint::cmd::IDMB_RNDRECTTOOL);
        assert_eq!(paint::PALETTE_28.len(), 28);
        assert_eq!(paint::PALETTE_28[0], (0, 0, 0));
        assert_eq!(paint::PALETTE_28[14], (255, 255, 255));
        assert_eq!(paint::PALETTE_28[27], (255, 128, 64));

        assert_eq!(
            translate_accelerator(paint::MAIN_ACCEL, b'R' as u16, true, false, false),
            Some(paint::cmd::ID_IMAGE_FLIP_ROTATE)
        );
        assert_eq!(
            translate_accelerator(paint::MAIN_ACCEL, b'W' as u16, true, false, false),
            Some(paint::cmd::ID_IMAGE_STRETCH_SKEW)
        );
        assert_eq!(
            translate_accelerator(paint::MAIN_ACCEL, b'I' as u16, true, false, false),
            Some(paint::cmd::ID_IMAGE_INVERT_COLORS)
        );
        assert_eq!(
            translate_accelerator(paint::MAIN_ACCEL, b'E' as u16, true, false, false),
            Some(paint::cmd::ID_IMAGE_ATTRIBUTES)
        );
        assert_eq!(
            translate_accelerator(paint::MAIN_ACCEL, b'N' as u16, true, true, false),
            Some(paint::cmd::ID_IMAGE_CLEAR_IMAGE)
        );

        let mut p = paint::PaintState::default();
        assert!(p.dispatch_command(paint::cmd::IDMB_FILLTOOL));
        assert_eq!(p.active_tool_id, paint::cmd::IDMB_FILLTOOL);
        assert!(p.dispatch_command(paint::cmd::ID_VIEW_ZOOM_400));
        assert_eq!(p.zoom_percent, 400);
        assert!(p.dispatch_command(paint::cmd::ID_IMAGE_INVERT_COLORS));
        assert_eq!(p.invert_count, 1);
    }

    #[test]
    fn regedit_menus_accelerators_and_state_match_nt51() {
        let top_labels: Vec<String> = regedit::MAIN_MENU
            .menus
            .iter()
            .map(|m| strip_mnemonic(m.label))
            .collect();
        assert_eq!(top_labels, ["File", "Edit", "View", "Favorites", "Help"]);

        let ids = collect_menu_command_ids(regedit::MAIN_MENU.menus);
        for required in [
            regedit::cmd::ID_IMPORTREGFILE,
            regedit::cmd::ID_EXPORTREGFILE,
            regedit::cmd::ID_LOADHIVE,
            regedit::cmd::ID_UNLOADHIVE,
            regedit::cmd::ID_CONNECT,
            regedit::cmd::ID_NEWKEY,
            regedit::cmd::ID_NEWSTRINGVALUE,
            regedit::cmd::ID_NEWBINARYVALUE,
            regedit::cmd::ID_NEWDWORDVALUE,
            regedit::cmd::ID_NEWMULTSZVALUE,
            regedit::cmd::ID_NEWEXPSZVALUE,
            regedit::cmd::ID_PERMISSIONS,
            regedit::cmd::ID_COPYKEYNAME,
            regedit::cmd::ID_FIND,
            regedit::cmd::ID_FINDNEXT,
        ] {
            assert!(ids.contains(&required), "missing regedit command {required:#x}");
        }

        assert_eq!(
            translate_accelerator(regedit::MAIN_ACCEL, b'F' as u16, true, false, false),
            Some(regedit::cmd::ID_FIND)
        );
        assert_eq!(
            translate_accelerator(regedit::MAIN_ACCEL, vk::VK_F3, false, false, false),
            Some(regedit::cmd::ID_FINDNEXT)
        );
        assert_eq!(
            translate_accelerator(regedit::MAIN_ACCEL, vk::VK_F5, false, false, false),
            Some(regedit::cmd::ID_REFRESH)
        );

        let mut r = regedit::RegeditState::default();
        r.selected_key_path = "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT".to_string();
        assert!(r.dispatch_command(regedit::cmd::ID_COPYKEYNAME));
        assert_eq!(
            r.copied_key_name.as_deref(),
            Some("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT")
        );
        assert!(r.dispatch_command(regedit::cmd::ID_CYCLEFOCUS));
        assert_eq!(r.focus_pane, regedit::FocusPane::ValueList);
    }

    #[test]
    fn control_panel_categories_and_applets_match_nt51() {
        assert_eq!(control_panel::XP_CATEGORIES.len(), 10);
        assert_eq!(control_panel::WIN7_CATEGORIES.len(), 8);

        let appearance = control_panel::applets_in_xp_category(
            control_panel::xp_cat::APPEARANCE_AND_THEMES,
        );
        assert!(appearance.iter().any(|a| a.module == "desk.cpl" && a.title == "Display"));

        let network = control_panel::applets_in_xp_category(
            control_panel::xp_cat::NETWORK_AND_INTERNET,
        );
        assert!(network.iter().any(|a| a.module == "inetcpl.cpl"));
        assert!(network.iter().any(|a| a.module == "ncpa.cpl"));
    }
}
