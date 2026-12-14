#![forbid(unsafe_code)]

//! Wave 321: 1-by-1 NT 5.1 Program Parity Sweep for Notepad, WordPad, and Paint.
//!
//! Verified directly against `/home/dev/src/NT5.1/Source/XPSP1/NT/`:
//! - `shell/osshell/accesory/notepad/{notepad.rc, notepad.h, notepad.dlg, notepad.c}`
//! - `shell/osshell/accesory/wordpad/{wordpad.rc, resource.h, mainfrm.cpp, formatba.cpp, ruler.cpp, colorlis.cpp, datedial.cpp}`
//! - `shell/osshell/accesory/mspaint/{mspaint.rc, resource.h, toolbox.cpp, colorsrc.cpp, bar.cpp}`
//! - `public/sdk/inc/mfc42/afxres.h` (MFC standard command IDs)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Shared Win32 Resource & Draw-Call Primitives
// ============================================================================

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
    pub const VK_F3: u16 = 0x72;
    pub const VK_F5: u16 = 0x74;
    pub const VK_F6: u16 = 0x75;
}

/// Win32 `ACCEL` `fVirt` flag bits (`winuser.h`).
pub mod accel_flags {
    pub const VIRTKEY: u8 = 0x01;
    pub const NOINVERT: u8 = 0x02;
    pub const SHIFT: u8 = 0x04;
    pub const CONTROL: u8 = 0x08;
    pub const ALT: u8 = 0x10;
}

/// Standard Win32 dialog button IDs (`winuser.h`).
pub mod dlg_id {
    pub const IDOK: u16 = 1;
    pub const IDCANCEL: u16 = 2;
    pub const IDC_STATIC: u16 = 0xFFFF;
}

/// Standard MFC 4.2 command IDs (`afxres.h`) shared by WordPad and Paint.
pub mod afx_id {
    pub const ID_SEPARATOR: u16 = 0;

    pub const ID_FILE_NEW: u16 = 0xE100;
    pub const ID_FILE_OPEN: u16 = 0xE101;
    pub const ID_FILE_CLOSE: u16 = 0xE102;
    pub const ID_FILE_SAVE: u16 = 0xE103;
    pub const ID_FILE_SAVE_AS: u16 = 0xE104;
    pub const ID_FILE_PAGE_SETUP: u16 = 0xE105;
    pub const ID_FILE_PRINT_SETUP: u16 = 0xE106;
    pub const ID_FILE_PRINT: u16 = 0xE107;
    pub const ID_FILE_PRINT_DIRECT: u16 = 0xE108;
    pub const ID_FILE_PRINT_PREVIEW: u16 = 0xE109;
    pub const ID_FILE_UPDATE: u16 = 0xE10A;
    pub const ID_FILE_SAVE_COPY_AS: u16 = 0xE10B;
    pub const ID_FILE_SEND_MAIL: u16 = 0xE10C;
    pub const ID_FILE_MRU_FILE1: u16 = 0xE110;

    pub const ID_EDIT_CLEAR: u16 = 0xE120;
    pub const ID_EDIT_CLEAR_ALL: u16 = 0xE121;
    pub const ID_EDIT_COPY: u16 = 0xE122;
    pub const ID_EDIT_CUT: u16 = 0xE123;
    pub const ID_EDIT_FIND: u16 = 0xE124;
    pub const ID_EDIT_PASTE: u16 = 0xE125;
    pub const ID_EDIT_PASTE_LINK: u16 = 0xE126;
    pub const ID_EDIT_PASTE_SPECIAL: u16 = 0xE127;
    pub const ID_EDIT_REPEAT: u16 = 0xE128;
    pub const ID_EDIT_REPLACE: u16 = 0xE129;
    pub const ID_EDIT_SELECT_ALL: u16 = 0xE12A;
    pub const ID_EDIT_UNDO: u16 = 0xE12B;
    pub const ID_EDIT_REDO: u16 = 0xE12C;

    pub const ID_APP_ABOUT: u16 = 0xE140;
    pub const ID_APP_EXIT: u16 = 0xE141;
    pub const ID_HELP_INDEX: u16 = 0xE142;
    pub const ID_CONTEXT_HELP: u16 = 0xE145;
    pub const ID_HELP: u16 = 0xE146;
    pub const ID_NEXT_PANE: u16 = 0xE150;
    pub const ID_PREV_PANE: u16 = 0xE151;

    pub const ID_FORMAT_FONT: u16 = 0xE160;

    pub const ID_OLE_INSERT_NEW: u16 = 0xE200;
    pub const ID_OLE_EDIT_LINKS: u16 = 0xE201;
    pub const ID_OLE_EDIT_PROPERTIES: u16 = 0xE204;
    pub const ID_OLE_VERB_FIRST: u16 = 0xE210;

    pub const ID_VIEW_TOOLBAR: u16 = 0xE800;
    pub const ID_VIEW_STATUS_BAR: u16 = 0xE801;
}

/// 24-bit RGB color (matches Win32 `COLORREF` components).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    pub const fn invert(self) -> Self {
        Self {
            r: 255 - self.r,
            g: 255 - self.g,
            b: 255 - self.b,
        }
    }

    pub const fn to_colorref(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }
}

/// Axis-aligned rectangle in client pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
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

/// Look up the first matching command ID in a Win32 accelerator table.
pub fn lookup_accelerator(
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

/// Kind of entry in a Win32 `MENU` resource.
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
            default_grayed: true,
            children: &[],
        }
    }

    pub const fn sep() -> Self {
        Self {
            id: 0,
            label: "",
            shortcut_text: "",
            kind: MenuItemKind::Separator,
            default_grayed: false,
            children: &[],
        }
    }

    pub const fn popup(label: &'static str, children: &'static [MenuItemSpec]) -> Self {
        Self {
            id: 0,
            label,
            shortcut_text: "",
            kind: MenuItemKind::Popup,
            default_grayed: false,
            children,
        }
    }
}

/// Recursively locate a command item in a `'static` menu tree by command ID.
pub fn find_menu_item(
    items: &'static [MenuItemSpec],
    command_id: u16,
) -> Option<&'static MenuItemSpec> {
    for item in items {
        match item.kind {
            MenuItemKind::Command if item.id == command_id => return Some(item),
            MenuItemKind::Popup => {
                if let Some(found) = find_menu_item(item.children, command_id) {
                    return Some(found);
                }
            }
            _ => {}
        }
    }
    None
}

/// Static specification of a Win32 dialog control (`DIALOG` resource).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DialogControlSpec {
    pub id: u16,
    pub class_name: &'static str,
    pub text: &'static str,
    pub x: i16,
    pub y: i16,
    pub w: i16,
    pub h: i16,
}

impl DialogControlSpec {
    pub const fn new(
        id: u16,
        class_name: &'static str,
        text: &'static str,
        x: i16,
        y: i16,
        w: i16,
        h: i16,
    ) -> Self {
        Self {
            id,
            class_name,
            text,
            x,
            y,
            w,
            h,
        }
    }
}

/// Static specification of a Win32 `DIALOG` resource.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DialogSpec {
    pub id: u16,
    pub caption: &'static str,
    pub width_dlu: u16,
    pub height_dlu: u16,
    pub font_name: &'static str,
    pub font_size: u8,
    pub controls: &'static [DialogControlSpec],
}

/// Deterministic UI draw calls emitted by Notepad, WordPad, and Paint renderers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditorDrawCall {
    FillRect {
        rect: Rect,
        color: Rgb,
    },
    StrokeRect {
        rect: Rect,
        color: Rgb,
    },
    DrawLine {
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color: Rgb,
    },
    DrawText {
        x: i32,
        y: i32,
        text: String,
        color: Rgb,
        bold: bool,
        italic: bool,
        underline: bool,
        font_face: String,
        point_size: u16,
    },
    MenuBar {
        rect: Rect,
        top_labels: Vec<String>,
    },
    StatusBar {
        rect: Rect,
        panes: Vec<String>,
    },
    ScrollBar {
        rect: Rect,
        horizontal: bool,
    },
    ToolButton {
        rect: Rect,
        command_id: u16,
        label: String,
        pressed: bool,
        enabled: bool,
    },
    PaletteSwatch {
        rect: Rect,
        index: u8,
        color: Rgb,
        is_fg: bool,
        is_bg: bool,
    },
    RulerTick {
        x: i32,
        y: i32,
        height: i32,
        label: Option<String>,
    },
}

// ============================================================================
// 1. NOTEPAD (NT 5.1 XP SP1: notepad.rc / notepad.h / notepad.dlg / notepad.c)
// ============================================================================

pub mod notepad {
    use super::*;

    /// Exact command IDs from `notepad.h`.
    pub mod cmd {
        // File
        pub const M_NEW: u16 = 1;
        pub const M_OPEN: u16 = 2;
        pub const M_SAVE: u16 = 3;
        pub const M_SAVEAS: u16 = 4;
        pub const M_PAGESETUP: u16 = 5;
        pub const M_PRINT: u16 = 6;
        pub const M_EXIT: u16 = 7;

        // Edit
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

        // Format
        pub const M_WW: u16 = 32;
        pub const M_SETFONT: u16 = 33;

        // Help
        pub const M_HELP: u16 = 64;
        pub const M_ABOUT: u16 = 65;
    }

    /// Exact dialog and control IDs from `notepad.h`.
    pub mod dlg {
        pub const IDD_ABORTPRINT: u16 = 11;
        pub const IDD_PAGESETUP: u16 = 12;
        pub const IDD_SAVEDIALOG: u16 = 13;
        pub const IDD_GOTODIALOG: u16 = 14;

        pub const ID_HEADER: u16 = 30;
        pub const ID_FOOTER: u16 = 31;
        pub const ID_HEADER_LABEL: u16 = 32;
        pub const ID_FOOTER_LABEL: u16 = 33;

        pub const IDC_FILETYPE: u16 = 257;
        pub const IDC_GOTO: u16 = 258;
        pub const IDC_ENCODING: u16 = 259;

        // Standard Page Setup control IDs in IDD_PAGESETUP (notepad.dlg)
        pub const IDC_MARGIN_LEFT: u16 = 1155;
        pub const IDC_MARGIN_TOP: u16 = 1156;
        pub const IDC_MARGIN_RIGHT: u16 = 1157;
        pub const IDC_MARGIN_BOTTOM: u16 = 1158;
        pub const IDC_ORIENT_PORTRAIT: u16 = 1056;
        pub const IDC_ORIENT_LANDSCAPE: u16 = 1057;
    }

    /// Exact strings from `notepad.rc` STRINGTABLE.
    pub const IDS_UNTITLED: &str = "Untitled";
    pub const IDS_NOTEPAD: &str = " - Notepad";
    pub const IDS_HEADER_DEFAULT: &str = "&f";
    pub const IDS_FOOTER_DEFAULT: &str = "Page &p";
    pub const IDS_LINEERROR: &str = "Notepad - Goto Line";
    pub const IDS_LINETOOLARGE: &str = "Line number out of range";

    static FILE_MENU: &[MenuItemSpec] = &[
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

    static EDIT_MENU: &[MenuItemSpec] = &[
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

    static FORMAT_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::M_WW, "&Word Wrap", ""),
        MenuItemSpec::cmd(cmd::M_SETFONT, "&Font...", ""),
    ];

    static VIEW_MENU: &[MenuItemSpec] = &[MenuItemSpec::cmd(cmd::M_STATUSBAR, "&Status Bar", "")];

    static HELP_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::M_HELP, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::M_ABOUT, "&About Notepad", ""),
    ];

    /// Exact `ID_MENUBAR` top-level menu from `notepad.rc`.
    pub static MAIN_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::popup("&File", FILE_MENU),
        MenuItemSpec::popup("&Edit", EDIT_MENU),
        MenuItemSpec::popup("F&ormat", FORMAT_MENU),
        MenuItemSpec::popup("&View", VIEW_MENU),
        MenuItemSpec::popup("&Help", HELP_MENU),
    ];

    /// Exact `MainAcc` accelerator table from `notepad.rc` lines 76-95.
    pub static MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(b'N' as u16, cmd::M_NEW, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'O' as u16, cmd::M_OPEN, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'S' as u16, cmd::M_SAVE, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'P' as u16, cmd::M_PRINT, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::M_COPY, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(vk::VK_F1, cmd::M_HELP, accel_flags::VIRTKEY),
        AcceleratorEntry::new(vk::VK_F3, cmd::M_FINDNEXT, accel_flags::VIRTKEY),
        AcceleratorEntry::new(vk::VK_F5, cmd::M_DATETIME, accel_flags::VIRTKEY),
        AcceleratorEntry::new(b'G' as u16, cmd::M_GOTO, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(
            b'F' as u16,
            cmd::M_FIND,
            accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT,
        ),
        AcceleratorEntry::new(
            b'H' as u16,
            cmd::M_REPLACE,
            accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT,
        ),
        AcceleratorEntry::new(vk::VK_BACK, cmd::M_UNDO, accel_flags::VIRTKEY | accel_flags::ALT),
        AcceleratorEntry::new(b'Z' as u16, cmd::M_UNDO, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'X' as u16, cmd::M_CUT, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'C' as u16, cmd::M_COPY, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'V' as u16, cmd::M_PASTE, accel_flags::VIRTKEY | accel_flags::CONTROL),
        AcceleratorEntry::new(b'A' as u16, cmd::M_SELECTALL, accel_flags::VIRTKEY | accel_flags::CONTROL),
    ];

    static GOTO_CONTROLS: &[DialogControlSpec] = &[
        DialogControlSpec::new(1200, "Static", "&Line Number:", 7, 9, 50, 10),
        DialogControlSpec::new(dlg::IDC_GOTO, "Edit", "", 55, 7, 57, 12),
        DialogControlSpec::new(dlg_id::IDOK, "Button", "OK", 7, 34, 50, 14),
        DialogControlSpec::new(dlg_id::IDCANCEL, "Button", "Cancel", 78, 34, 50, 14),
    ];

    /// Exact `IDD_GOTODIALOG` from `notepad.dlg`.
    pub static GOTO_DIALOG: DialogSpec = DialogSpec {
        id: dlg::IDD_GOTODIALOG,
        caption: "Goto line",
        width_dlu: 180,
        height_dlu: 57,
        font_name: "MS Shell Dlg",
        font_size: 8,
        controls: GOTO_CONTROLS,
    };

    static PAGESETUP_CONTROLS: &[DialogControlSpec] = &[
        DialogControlSpec::new(1073, "Button", "Paper", 8, 8, 224, 56),
        DialogControlSpec::new(1072, "Button", "Orientation", 8, 69, 64, 56),
        DialogControlSpec::new(dlg::IDC_ORIENT_PORTRAIT, "Button", "P&ortrait", 16, 82, 52, 12),
        DialogControlSpec::new(dlg::IDC_ORIENT_LANDSCAPE, "Button", "L&andscape", 16, 103, 52, 12),
        DialogControlSpec::new(1075, "Button", "Margins", 80, 69, 152, 56),
        DialogControlSpec::new(dlg::IDC_MARGIN_LEFT, "Edit", "", 120, 82, 28, 12),
        DialogControlSpec::new(dlg::IDC_MARGIN_RIGHT, "Edit", "", 196, 82, 28, 12),
        DialogControlSpec::new(dlg::IDC_MARGIN_TOP, "Edit", "", 120, 103, 28, 12),
        DialogControlSpec::new(dlg::IDC_MARGIN_BOTTOM, "Edit", "", 196, 103, 28, 12),
        DialogControlSpec::new(dlg::ID_HEADER_LABEL, "Static", "&Header:", 8, 135, 29, 8),
        DialogControlSpec::new(dlg::ID_HEADER, "Edit", "", 56, 134, 174, 12),
        DialogControlSpec::new(dlg::ID_FOOTER_LABEL, "Static", "&Footer:", 8, 154, 29, 8),
        DialogControlSpec::new(dlg::ID_FOOTER, "Edit", "", 56, 153, 174, 12),
        DialogControlSpec::new(dlg_id::IDOK, "Button", "OK", 190, 174, 50, 14),
        DialogControlSpec::new(dlg_id::IDCANCEL, "Button", "Cancel", 244, 174, 50, 14),
        DialogControlSpec::new(1026, "Button", "&Printer...", 298, 174, 50, 14),
    ];

    /// Exact `IDD_PAGESETUP` from `notepad.dlg`.
    pub static PAGESETUP_DIALOG: DialogSpec = DialogSpec {
        id: dlg::IDD_PAGESETUP,
        caption: "Page Setup",
        width_dlu: 356,
        height_dlu: 196,
        font_name: "MS Shell Dlg",
        font_size: 8,
        controls: PAGESETUP_CONTROLS,
    };

    /// Direction for Notepad's Find/Replace dialog (`FR_DOWN`).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum SearchDirection {
        Up,
        Down,
    }

    /// Modeless Find/Replace dialog state.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct FindReplaceState {
        pub find_what: String,
        pub replace_with: String,
        pub match_case: bool,
        pub direction: SearchDirection,
        pub dialog_open: bool,
        pub replace_mode: bool,
    }

    impl Default for FindReplaceState {
        fn default() -> Self {
            Self {
                find_what: String::new(),
                replace_with: String::new(),
                match_case: false,
                direction: SearchDirection::Down,
                dialog_open: false,
                replace_mode: false,
            }
        }
    }

    /// Page Setup configuration (`g_PageSetupDlg` + `chPageText` in `notepad.c`).
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct PageSetup {
        pub metric: bool,
        pub margin_left: u32,
        pub margin_right: u32,
        pub margin_top: u32,
        pub margin_bottom: u32,
        pub landscape: bool,
        pub header: String,
        pub footer: String,
    }

    impl PageSetup {
        /// Default US locale values from `notepad.c` lines 245-249 (thousandths of an inch).
        pub fn default_us() -> Self {
            Self {
                metric: false,
                margin_left: 750,
                margin_right: 750,
                margin_top: 1000,
                margin_bottom: 1000,
                landscape: false,
                header: IDS_HEADER_DEFAULT.to_string(),
                footer: IDS_FOOTER_DEFAULT.to_string(),
            }
        }

        /// Default metric locale values from `notepad.c` lines 254-258 (hundredths of a mm).
        pub fn default_metric() -> Self {
            Self {
                metric: true,
                margin_left: 2000,
                margin_right: 2000,
                margin_top: 2500,
                margin_bottom: 2500,
                landscape: false,
                header: IDS_HEADER_DEFAULT.to_string(),
                footer: IDS_FOOTER_DEFAULT.to_string(),
            }
        }

        /// Expand Notepad's header/footer escape codes (`IDS_LETTERS = "fFpPtTdDcCrRlL"`).
        pub fn expand_template(
            template: &str,
            filename: &str,
            page: u32,
            time_str: &str,
            date_str: &str,
        ) -> String {
            let mut out = String::new();
            let mut chars = template.chars().peekable();
            while let Some(ch) = chars.next() {
                if ch == '&' {
                    if let Some(&next) = chars.peek() {
                        chars.next();
                        match next {
                            'f' | 'F' => out.push_str(filename),
                            'p' | 'P' => out.push_str(&format!("{page}")),
                            't' | 'T' => out.push_str(time_str),
                            'd' | 'D' => out.push_str(date_str),
                            '&' => out.push('&'),
                            // Alignment directives (&l, &c, &r) control layout alignment, not text.
                            'l' | 'L' | 'c' | 'C' | 'r' | 'R' => {}
                            other => {
                                out.push('&');
                                out.push(other);
                            }
                        }
                    } else {
                        out.push('&');
                    }
                } else {
                    out.push(ch);
                }
            }
            out
        }
    }

    /// Result of `Go To Line` (`IDD_GOTODIALOG`).
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum GotoResult {
        Moved { line: usize, col: usize, offset: usize },
        OutOfRange { title: &'static str, message: &'static str },
        DisabledByWordWrap,
    }

    /// Full NT 5.1 Notepad runtime state.
    #[derive(Debug, Clone)]
    pub struct NotepadState {
        pub filename: String,
        pub text: String,
        pub sel_start: usize,
        pub sel_end: usize,
        pub undo_buffer: Option<String>,
        pub word_wrap: bool,
        pub status_bar_visible: bool,
        pub last_status_bar_before_wrap: bool,
        pub status_bar_menu_enabled: bool,
        pub goto_menu_enabled: bool,
        pub find_replace: FindReplaceState,
        pub page_setup: PageSetup,
        pub font_face: String,
        pub font_size: u16,
        pub dirty: bool,
    }

    impl Default for NotepadState {
        fn default() -> Self {
            Self::new()
        }
    }

    impl NotepadState {
        pub fn new() -> Self {
            Self {
                filename: IDS_UNTITLED.to_string(),
                text: String::new(),
                sel_start: 0,
                sel_end: 0,
                undo_buffer: None,
                word_wrap: false,
                status_bar_visible: false,
                last_status_bar_before_wrap: false,
                status_bar_menu_enabled: true,
                goto_menu_enabled: true,
                find_replace: FindReplaceState::default(),
                page_setup: PageSetup::default_us(),
                font_face: "Lucida Console".to_string(),
                font_size: 10,
                dirty: false,
            }
        }

        pub fn window_title(&self) -> String {
            format!("{}{}", self.filename, IDS_NOTEPAD)
        }

        pub fn set_text(&mut self, new_text: &str) {
            self.undo_buffer = Some(self.text.clone());
            self.text = new_text.to_string();
            self.sel_start = self.text.len();
            self.sel_end = self.text.len();
            self.dirty = true;
        }

        /// Compute 1-based `(line, col)` matching `UpdateStatusBar` in `notepad.c`.
        pub fn line_col(&self) -> (usize, usize) {
            let pos = self.sel_start.min(self.text.len());
            let prefix = &self.text[..pos];
            let mut line = 1usize;
            let mut col = 1usize;
            for ch in prefix.chars() {
                if ch == '\n' {
                    line += 1;
                    col = 1;
                } else if ch != '\r' {
                    col += 1;
                }
            }
            (line, col)
        }

        /// Exact NT 5.1 status bar text (`IDS_LINECOL = "   Ln %d, Col %d  "`).
        pub fn status_bar_line_col_text(&self) -> String {
            let (line, col) = self.line_col();
            format!("   Ln {line}, Col {col}  ")
        }

        pub fn line_count(&self) -> usize {
            self.text.bytes().filter(|&b| b == b'\n').count() + 1
        }

        /// Authentic NT 5.1 Word Wrap toggle (`notepad.c` lines 824-869):
        /// Turning Word Wrap ON hides Status Bar, remembers `fLastStatus`, grays
        /// `M_STATUSBAR` and `M_GOTO`. Turning Word Wrap OFF re-enables both and
        /// restores the saved Status Bar state.
        pub fn toggle_word_wrap(&mut self) {
            self.word_wrap = !self.word_wrap;
            if self.word_wrap {
                self.last_status_bar_before_wrap = self.status_bar_visible;
                self.status_bar_visible = false;
                self.status_bar_menu_enabled = false;
                self.goto_menu_enabled = false;
            } else {
                self.status_bar_menu_enabled = true;
                self.goto_menu_enabled = true;
                if self.last_status_bar_before_wrap {
                    self.status_bar_visible = true;
                }
            }
        }

        /// Toggle `View -> Status Bar` (`M_STATUSBAR`). Ignored while Word Wrap is on.
        pub fn toggle_status_bar(&mut self) -> bool {
            if !self.status_bar_menu_enabled {
                return false;
            }
            self.status_bar_visible = !self.status_bar_visible;
            true
        }

        /// Execute `Edit -> Go To...` (`M_GOTO`, 1-based line number).
        pub fn goto_line(&mut self, target_line: usize) -> GotoResult {
            if !self.goto_menu_enabled {
                return GotoResult::DisabledByWordWrap;
            }
            if target_line == 0 || target_line > self.line_count() {
                return GotoResult::OutOfRange {
                    title: IDS_LINEERROR,
                    message: IDS_LINETOOLARGE,
                };
            }
            let mut cur_line = 1usize;
            let mut offset = 0usize;
            for (idx, b) in self.text.bytes().enumerate() {
                if cur_line == target_line {
                    offset = idx;
                    break;
                }
                if b == b'\n' {
                    cur_line += 1;
                    offset = idx + 1;
                }
            }
            if target_line == 1 {
                offset = 0;
            }
            self.sel_start = offset;
            self.sel_end = offset;
            let (line, col) = self.line_col();
            GotoResult::Moved { line, col, offset }
        }

        /// Find Next (`M_FINDNEXT` / `F3`) honoring `match_case` and `direction` (`Up`/`Down`).
        pub fn find_next(&mut self) -> Option<(usize, usize)> {
            let needle = self.find_replace.find_what.as_str();
            if needle.is_empty() {
                return None;
            }
            let (hay_cmp, needle_cmp) = if self.find_replace.match_case {
                (self.text.clone(), needle.to_string())
            } else {
                (self.text.to_ascii_lowercase(), needle.to_ascii_lowercase())
            };

            let found_start = match self.find_replace.direction {
                SearchDirection::Down => {
                    let start = self.sel_end.min(hay_cmp.len());
                    hay_cmp[start..].find(&needle_cmp).map(|rel| start + rel)
                }
                SearchDirection::Up => {
                    let end = self.sel_start.min(hay_cmp.len());
                    hay_cmp[..end].rfind(&needle_cmp)
                }
            }?;

            let found_end = found_start + needle.len();
            self.sel_start = found_start;
            self.sel_end = found_end;
            Some((found_start, found_end))
        }

        /// Replace all occurrences (`FR_REPLACEALL`) honoring `match_case`.
        pub fn replace_all(&mut self) -> usize {
            let needle = self.find_replace.find_what.clone();
            if needle.is_empty() {
                return 0;
            }
            let replacement = self.find_replace.replace_with.clone();
            let hay_cmp = if self.find_replace.match_case {
                self.text.clone()
            } else {
                self.text.to_ascii_lowercase()
            };
            let needle_cmp = if self.find_replace.match_case {
                needle.clone()
            } else {
                needle.to_ascii_lowercase()
            };

            let mut out = String::with_capacity(self.text.len());
            let mut count = 0usize;
            let mut cursor = 0usize;
            while let Some(rel) = hay_cmp[cursor..].find(&needle_cmp) {
                let match_start = cursor + rel;
                out.push_str(&self.text[cursor..match_start]);
                out.push_str(&replacement);
                cursor = match_start + needle.len();
                count += 1;
            }
            if count > 0 {
                out.push_str(&self.text[cursor..]);
                self.undo_buffer = Some(self.text.clone());
                self.text = out;
                self.sel_start = 0;
                self.sel_end = 0;
                self.dirty = true;
            }
            count
        }

        /// Insert Time/Date (`M_DATETIME` / `F5`) at the current selection.
        pub fn insert_datetime(&mut self, formatted_dt: &str) {
            let start = self.sel_start.min(self.text.len());
            let end = self.sel_end.min(self.text.len()).max(start);
            self.undo_buffer = Some(self.text.clone());
            self.text.replace_range(start..end, formatted_dt);
            let new_pos = start + formatted_dt.len();
            self.sel_start = new_pos;
            self.sel_end = new_pos;
            self.dirty = true;
        }

        /// Select All (`M_SELECTALL` / `Ctrl+A`).
        pub fn select_all(&mut self) {
            self.sel_start = 0;
            self.sel_end = self.text.len();
        }

        /// Undo (`M_UNDO` / `Ctrl+Z`).
        pub fn undo(&mut self) -> bool {
            if let Some(prev) = self.undo_buffer.take() {
                let current = core::mem::replace(&mut self.text, prev);
                self.undo_buffer = Some(current);
                self.sel_start = self.sel_start.min(self.text.len());
                self.sel_end = self.sel_start;
                true
            } else {
                false
            }
        }

        /// Emit NT 5.1 Notepad client draw calls.
        pub fn render(&self, width: i32, height: i32) -> Vec<EditorDrawCall> {
            let mut calls = Vec::new();
            let menu_h = 19;
            let status_h = if self.status_bar_visible { 20 } else { 0 };
            let edit_h = (height - menu_h - status_h).max(0);

            calls.push(EditorDrawCall::MenuBar {
                rect: Rect::new(0, 0, width, menu_h),
                top_labels: MAIN_MENU.iter().map(|m| m.label.to_string()).collect(),
            });

            calls.push(EditorDrawCall::FillRect {
                rect: Rect::new(0, menu_h, width, edit_h),
                color: Rgb::new(255, 255, 255),
            });

            // Vertical scrollbar is always present (ES_STD includes WS_VSCROLL).
            calls.push(EditorDrawCall::ScrollBar {
                rect: Rect::new(width - 16, menu_h, 16, edit_h),
                horizontal: false,
            });

            // Horizontal scrollbar is present only when Word Wrap is OFF (notepad.c line 825).
            if !self.word_wrap {
                calls.push(EditorDrawCall::ScrollBar {
                    rect: Rect::new(0, menu_h + edit_h - 16, (width - 16).max(0), 16),
                    horizontal: true,
                });
            }

            let mut y = menu_h + 2;
            for line in self.text.split('\n') {
                let clean = line.trim_end_matches('\r');
                calls.push(EditorDrawCall::DrawText {
                    x: 4,
                    y,
                    text: clean.to_string(),
                    color: Rgb::new(0, 0, 0),
                    bold: false,
                    italic: false,
                    underline: false,
                    font_face: self.font_face.clone(),
                    point_size: self.font_size,
                });
                y += 14;
            }

            if self.status_bar_visible {
                calls.push(EditorDrawCall::StatusBar {
                    rect: Rect::new(0, height - status_h, width, status_h),
                    panes: vec![String::new(), self.status_bar_line_col_text()],
                });
            }

            calls
        }
    }
}

// ============================================================================
// 2. WORDPAD (NT 5.1 XP SP1: wordpad.rc / resource.h / mainfrm.cpp / formatba.cpp / ruler.cpp)
// ============================================================================

pub mod wordpad {
    use super::*;

    /// Exact command IDs from `wordpad/resource.h` and `afxres.h`.
    pub mod cmd {
        pub use super::afx_id::{
            ID_APP_ABOUT, ID_APP_EXIT, ID_CONTEXT_HELP, ID_EDIT_CLEAR, ID_EDIT_COPY, ID_EDIT_CUT,
            ID_EDIT_FIND, ID_EDIT_PASTE, ID_EDIT_PASTE_SPECIAL, ID_EDIT_REPEAT, ID_EDIT_REPLACE,
            ID_EDIT_SELECT_ALL, ID_EDIT_UNDO, ID_FILE_MRU_FILE1, ID_FILE_NEW, ID_FILE_OPEN,
            ID_FILE_PRINT, ID_FILE_PRINT_DIRECT, ID_FILE_PRINT_PREVIEW, ID_FILE_SAVE,
            ID_FILE_SAVE_AS, ID_FILE_SEND_MAIL, ID_FORMAT_FONT, ID_HELP_INDEX, ID_NEXT_PANE,
            ID_OLE_EDIT_LINKS, ID_OLE_EDIT_PROPERTIES, ID_OLE_INSERT_NEW, ID_OLE_VERB_FIRST,
            ID_PREV_PANE, ID_SEPARATOR, ID_VIEW_STATUS_BAR, ID_VIEW_TOOLBAR,
        };

        pub const ID_CANCEL_EDIT_CNTR: u16 = 32768;
        pub const ID_PAGE_SETUP: u16 = 32771;
        pub const ID_VIEW_OPTIONS: u16 = 32776;
        pub const ID_INSERT_BULLET: u16 = 32777;
        pub const ID_INSERT_DATE_TIME: u16 = 32778;
        pub const ID_FORMAT_PARAGRAPH: u16 = 32780;
        pub const ID_FORMAT_TABS: u16 = 32781;

        pub const ID_COLOR0: u16 = 32782;
        pub const ID_COLOR16: u16 = 32798;

        pub const ID_CHAR_BOLD: u16 = 32799;
        pub const ID_CHAR_ITALIC: u16 = 32800;
        pub const ID_CHAR_COLOR: u16 = 32801;
        pub const ID_CHAR_UNDERLINE: u16 = 32802;
        pub const ID_PARA_LEFT: u16 = 32803;
        pub const ID_PARA_CENTER: u16 = 32804;
        pub const ID_PARA_RIGHT: u16 = 32805;

        pub const ID_VIEW_FORMATBAR: u16 = 59396;
        pub const ID_VIEW_RULER: u16 = 59397;
    }

    /// Exact dialog and control IDs from `wordpad/resource.h`.
    pub mod dlg {
        pub const IDD_FORMAT_PARA: u16 = 143;
        pub const IDD_FORMAT_TAB: u16 = 145;
        pub const IDD_PAGE_SETUP_DIALOG: u16 = 150;
        pub const IDD_DATEDIALOG: u16 = 151;
        pub const IDC_FONTNAME: u16 = 165;
        pub const IDC_FONTSIZE: u16 = 166;
        pub const IDC_DATEDIALOG_LIST: u16 = 1018;
    }

    /// Exact font size dropdown list from `wordpad/formatba.cpp` line 30.
    pub const FORMAT_BAR_FONT_SIZES: [u16; 16] = [
        8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
    ];

    /// Exact 17-entry `IDR_COLOR_MENU` (`ID_COLOR0..=ID_COLOR16`) from `wordpad.rc` and `colorlis.cpp`.
    pub const COLOR_MENU: [(&str, u16, Rgb); 17] = [
        ("Black", 32782, Rgb::new(0, 0, 0)),
        ("Maroon", 32783, Rgb::new(128, 0, 0)),
        ("Green", 32784, Rgb::new(0, 128, 0)),
        ("Olive", 32785, Rgb::new(128, 128, 0)),
        ("Navy", 32786, Rgb::new(0, 0, 128)),
        ("Purple", 32787, Rgb::new(128, 0, 128)),
        ("Teal", 32788, Rgb::new(0, 128, 128)),
        ("Gray", 32789, Rgb::new(128, 128, 128)),
        ("Silver", 32790, Rgb::new(192, 192, 192)),
        ("Red", 32791, Rgb::new(255, 0, 0)),
        ("Lime", 32792, Rgb::new(0, 255, 0)),
        ("Yellow", 32793, Rgb::new(255, 255, 0)),
        ("Blue", 32794, Rgb::new(0, 0, 255)),
        ("Fuchsia", 32795, Rgb::new(255, 0, 255)),
        ("Aqua", 32796, Rgb::new(0, 255, 255)),
        ("White", 32797, Rgb::new(255, 255, 255)),
        ("Automatic", 32798, Rgb::new(0, 0, 0)),
    ];

    /// Exact Standard Toolbar button sequence from `wordpad/mainfrm.cpp` lines 63-81.
    pub const TOOLBAR_BUTTONS: [u16; 15] = [
        cmd::ID_FILE_NEW,
        cmd::ID_FILE_OPEN,
        cmd::ID_FILE_SAVE,
        cmd::ID_SEPARATOR,
        cmd::ID_FILE_PRINT_DIRECT,
        cmd::ID_FILE_PRINT_PREVIEW,
        cmd::ID_SEPARATOR,
        cmd::ID_EDIT_FIND,
        cmd::ID_SEPARATOR,
        cmd::ID_EDIT_CUT,
        cmd::ID_EDIT_COPY,
        cmd::ID_EDIT_PASTE,
        cmd::ID_EDIT_UNDO,
        cmd::ID_SEPARATOR,
        cmd::ID_INSERT_DATE_TIME,
    ];

    /// Exact Format Bar button sequence from `wordpad/mainfrm.cpp` lines 94-113 (after font combos).
    pub const FORMATBAR_BUTTONS: [u16; 10] = [
        cmd::ID_CHAR_BOLD,
        cmd::ID_CHAR_ITALIC,
        cmd::ID_CHAR_UNDERLINE,
        cmd::ID_CHAR_COLOR,
        cmd::ID_SEPARATOR,
        cmd::ID_PARA_LEFT,
        cmd::ID_PARA_CENTER,
        cmd::ID_PARA_RIGHT,
        cmd::ID_SEPARATOR,
        cmd::ID_INSERT_BULLET,
    ];

    static FILE_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_FILE_NEW, "&New...", "Ctrl+N"),
        MenuItemSpec::cmd(cmd::ID_FILE_OPEN, "&Open...", "Ctrl+O"),
        MenuItemSpec::cmd(cmd::ID_FILE_SAVE, "&Save", "Ctrl+S"),
        MenuItemSpec::cmd(cmd::ID_FILE_SAVE_AS, "Save &As...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_FILE_PRINT, "&Print...", "Ctrl+P"),
        MenuItemSpec::cmd(cmd::ID_FILE_PRINT_PREVIEW, "Print Pre&view", ""),
        MenuItemSpec::cmd(cmd::ID_PAGE_SETUP, "Page Set&up...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd_grayed(cmd::ID_FILE_MRU_FILE1, "Recent File", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_FILE_SEND_MAIL, "Sen&d...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_APP_EXIT, "E&xit", ""),
    ];

    static EDIT_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_EDIT_UNDO, "&Undo", "Ctrl+Z"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_EDIT_CUT, "Cu&t", "Ctrl+X"),
        MenuItemSpec::cmd(cmd::ID_EDIT_COPY, "&Copy", "Ctrl+C"),
        MenuItemSpec::cmd(cmd::ID_EDIT_PASTE, "&Paste", "Ctrl+V"),
        MenuItemSpec::cmd(cmd::ID_EDIT_PASTE_SPECIAL, "Paste &Special...", ""),
        MenuItemSpec::cmd(cmd::ID_EDIT_CLEAR, "Cle&ar", "Del"),
        MenuItemSpec::cmd(cmd::ID_EDIT_SELECT_ALL, "Select A&ll", "Ctrl+A"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_EDIT_FIND, "&Find...", "Ctrl+F"),
        MenuItemSpec::cmd(cmd::ID_EDIT_REPEAT, "Find &Next", "F3"),
        MenuItemSpec::cmd(cmd::ID_EDIT_REPLACE, "R&eplace...", "Ctrl+H"),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_OLE_EDIT_LINKS, "Lin&ks...", ""),
        MenuItemSpec::cmd(cmd::ID_OLE_EDIT_PROPERTIES, "Object P&roperties", "Alt+Enter"),
        MenuItemSpec::cmd(cmd::ID_OLE_VERB_FIRST, "<<OLE VERBS GO HERE>>", ""),
    ];

    static VIEW_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_VIEW_TOOLBAR, "&Toolbar", ""),
        MenuItemSpec::cmd(cmd::ID_VIEW_FORMATBAR, "&Format Bar", ""),
        MenuItemSpec::cmd(cmd::ID_VIEW_RULER, "&Ruler", ""),
        MenuItemSpec::cmd(cmd::ID_VIEW_STATUS_BAR, "&Status Bar", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_VIEW_OPTIONS, "&Options...", ""),
    ];

    static INSERT_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_INSERT_DATE_TIME, "&Date and Time...", ""),
        MenuItemSpec::cmd(cmd::ID_OLE_INSERT_NEW, "&Object...", ""),
    ];

    static FORMAT_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_FORMAT_FONT, "&Font...", ""),
        MenuItemSpec::cmd(cmd::ID_INSERT_BULLET, "&Bullet Style", ""),
        MenuItemSpec::cmd(cmd::ID_FORMAT_PARAGRAPH, "&Paragraph...", ""),
        MenuItemSpec::cmd(cmd::ID_FORMAT_TABS, "&Tabs...", ""),
    ];

    static HELP_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_HELP_INDEX, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_APP_ABOUT, "&About WordPad", ""),
    ];

    /// Exact `IDR_MAINFRAME` menu from `wordpad.rc` lines 64-129.
    pub static MAIN_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::popup("&File", FILE_MENU),
        MenuItemSpec::popup("&Edit", EDIT_MENU),
        MenuItemSpec::popup("&View", VIEW_MENU),
        MenuItemSpec::popup("&Insert", INSERT_MENU),
        MenuItemSpec::popup("F&ormat", FORMAT_MENU),
        MenuItemSpec::popup("&Help", HELP_MENU),
    ];

    /// Exact `IDR_MAINFRAME` accelerator table from `wordpad.rc` lines 336-371.
    pub static MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(b'A' as u16, cmd::ID_EDIT_SELECT_ALL, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'B' as u16, cmd::ID_CHAR_BOLD, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'B' as u16, cmd::ID_CHAR_BOLD, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'C' as u16, cmd::ID_EDIT_COPY, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'E' as u16, cmd::ID_PARA_CENTER, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'F' as u16, cmd::ID_EDIT_FIND, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'H' as u16, cmd::ID_EDIT_REPLACE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'I' as u16, cmd::ID_CHAR_ITALIC, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'I' as u16, cmd::ID_CHAR_ITALIC, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'L' as u16, cmd::ID_PARA_LEFT, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'N' as u16, cmd::ID_FILE_NEW, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'O' as u16, cmd::ID_FILE_OPEN, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'P' as u16, cmd::ID_FILE_PRINT, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'R' as u16, cmd::ID_PARA_RIGHT, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'S' as u16, cmd::ID_FILE_SAVE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'U' as u16, cmd::ID_CHAR_UNDERLINE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'U' as u16, cmd::ID_CHAR_UNDERLINE, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'V' as u16, cmd::ID_EDIT_PASTE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_BACK, cmd::ID_EDIT_UNDO, accel_flags::VIRTKEY | accel_flags::ALT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::ID_EDIT_CUT, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_ESCAPE, cmd::ID_CANCEL_EDIT_CNTR, accel_flags::VIRTKEY | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_F1, cmd::ID_CONTEXT_HELP, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_F3, cmd::ID_EDIT_REPEAT, accel_flags::VIRTKEY | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_F6, cmd::ID_NEXT_PANE, accel_flags::VIRTKEY | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_F6, cmd::ID_PREV_PANE, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::ID_EDIT_COPY, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::ID_EDIT_PASTE, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_RETURN, cmd::ID_OLE_EDIT_PROPERTIES, accel_flags::VIRTKEY | accel_flags::ALT | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'X' as u16, cmd::ID_EDIT_CUT, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'Z' as u16, cmd::ID_EDIT_UNDO, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
    ];

    static DATEDIALOG_CONTROLS: &[DialogControlSpec] = &[
        DialogControlSpec::new(1009, "Static", "&Available formats:", 7, 7, 111, 8),
        DialogControlSpec::new(dlg::IDC_DATEDIALOG_LIST, "ListBox", "", 7, 17, 113, 87),
        DialogControlSpec::new(dlg_id::IDOK, "Button", "OK", 127, 17, 50, 14),
        DialogControlSpec::new(dlg_id::IDCANCEL, "Button", "Cancel", 127, 34, 50, 14),
    ];

    /// Exact `IDD_DATEDIALOG` from `wordpad.rc` lines 507-518.
    pub static DATE_DIALOG: DialogSpec = DialogSpec {
        id: dlg::IDD_DATEDIALOG,
        caption: "Date and Time",
        width_dlu: 185,
        height_dlu: 112,
        font_name: "MS Shell Dlg",
        font_size: 8,
        controls: DATEDIALOG_CONTROLS,
    };

    /// Paragraph horizontal alignment (`PFA_LEFT` / `PFA_CENTER` / `PFA_RIGHT`).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ParagraphAlign {
        Left,
        Center,
        Right,
    }

    /// Character formatting run inside a WordPad paragraph.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct RichTextRun {
        pub text: String,
        pub font_face: String,
        pub point_size: u16,
        pub bold: bool,
        pub italic: bool,
        pub underline: bool,
        pub color: Rgb,
    }

    /// A single rich-text paragraph in WordPad.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct WordPadParagraph {
        pub alignment: ParagraphAlign,
        pub bulleted: bool,
        pub left_indent_twips: i32,
        pub first_line_indent_twips: i32,
        pub right_indent_twips: i32,
        pub runs: Vec<RichTextRun>,
    }

    impl WordPadParagraph {
        pub fn plain_text(&self) -> String {
            let mut out = String::new();
            for run in &self.runs {
                out.push_str(&run.text);
            }
            out
        }
    }

    /// WordPad Ruler state (`ruler.cpp`: 17px height, 0..6 inches, twip tab stops).
    /// 1 inch = 1440 twips; 6 inches = 8640 twips.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct RulerState {
        pub inches_max: u8,
        pub height_px: i32,
        pub left_indent_twips: i32,
        pub first_line_indent_twips: i32,
        pub right_margin_twips: i32,
        pub tab_stops_twips: Vec<i32>,
    }

    impl Default for RulerState {
        fn default() -> Self {
            Self {
                inches_max: 6,
                height_px: 17,
                left_indent_twips: 0,
                first_line_indent_twips: 0,
                right_margin_twips: 6 * 1440,
                tab_stops_twips: vec![720, 1440, 2160, 2880, 3600, 4320],
            }
        }
    }

    impl RulerState {
        /// Add a sorted, deduplicated tab stop in twips (max 32 per RichEdit `MAX_TAB_STOPS`).
        pub fn set_tab_stop(&mut self, twips: i32) -> bool {
            if twips <= 0 || twips > (self.inches_max as i32) * 1440 {
                return false;
            }
            if self.tab_stops_twips.contains(&twips) {
                return true;
            }
            if self.tab_stops_twips.len() >= 32 {
                return false;
            }
            self.tab_stops_twips.push(twips);
            self.tab_stops_twips.sort_unstable();
            true
        }

        pub fn clear_tab_stop(&mut self, twips: i32) -> bool {
            let before = self.tab_stops_twips.len();
            self.tab_stops_twips.retain(|&t| t != twips);
            self.tab_stops_twips.len() != before
        }

        pub fn clear_all_tabs(&mut self) {
            self.tab_stops_twips.clear();
        }
    }

    /// Available Date/Time formats matching `datedial.cpp` (short date, long date, time).
    pub fn available_date_time_formats(
        year: u16,
        month: u8,
        day: u8,
        hour24: u8,
        minute: u8,
        second: u8,
    ) -> Vec<String> {
        let month_name = match month {
            1 => "January",
            2 => "February",
            3 => "March",
            4 => "April",
            5 => "May",
            6 => "June",
            7 => "July",
            8 => "August",
            9 => "September",
            10 => "October",
            11 => "November",
            _ => "December",
        };
        let (hour12, ampm) = match hour24 {
            0 => (12, "AM"),
            1..=11 => (hour24, "AM"),
            12 => (12, "PM"),
            _ => (hour24 - 12, "PM"),
        };
        vec![
            format!("{month}/{day}/{year}"),
            format!("{month:02}/{day:02}/{:02}", year % 100),
            format!("{year}-{month:02}-{day:02}"),
            format!("{month_name} {day}, {year}"),
            format!("{hour12}:{minute:02}:{second:02} {ampm}"),
            format!("{hour24:02}:{minute:02}:{second:02}"),
        ]
    }

    /// Full NT 5.1 WordPad runtime state.
    #[derive(Debug, Clone)]
    pub struct WordPadState {
        pub document_name: String,
        pub show_toolbar: bool,
        pub show_format_bar: bool,
        pub show_ruler: bool,
        pub show_status_bar: bool,
        pub active_font_face: String,
        pub active_font_size: u16,
        pub active_bold: bool,
        pub active_italic: bool,
        pub active_underline: bool,
        pub active_color: Rgb,
        pub ruler: RulerState,
        pub paragraphs: Vec<WordPadParagraph>,
        pub current_para: usize,
        pub last_find: String,
        pub match_case: bool,
    }

    impl Default for WordPadState {
        fn default() -> Self {
            Self::new()
        }
    }

    impl WordPadState {
        pub fn new() -> Self {
            Self {
                document_name: "Document".to_string(),
                show_toolbar: true,
                show_format_bar: true,
                show_ruler: true,
                show_status_bar: true,
                active_font_face: "Times New Roman".to_string(),
                active_font_size: 10,
                active_bold: false,
                active_italic: false,
                active_underline: false,
                active_color: Rgb::new(0, 0, 0),
                ruler: RulerState::default(),
                paragraphs: vec![WordPadParagraph {
                    alignment: ParagraphAlign::Left,
                    bulleted: false,
                    left_indent_twips: 0,
                    first_line_indent_twips: 0,
                    right_indent_twips: 0,
                    runs: Vec::new(),
                }],
                current_para: 0,
                last_find: String::new(),
                match_case: false,
            }
        }

        /// Append text to the current paragraph using the active format-bar style.
        pub fn append_text(&mut self, text: &str) {
            if self.paragraphs.is_empty() {
                self.paragraphs.push(WordPadParagraph {
                    alignment: ParagraphAlign::Left,
                    bulleted: false,
                    left_indent_twips: 0,
                    first_line_indent_twips: 0,
                    right_indent_twips: 0,
                    runs: Vec::new(),
                });
                self.current_para = 0;
            }
            let idx = self.current_para.min(self.paragraphs.len() - 1);
            self.paragraphs[idx].runs.push(RichTextRun {
                text: text.to_string(),
                font_face: self.active_font_face.clone(),
                point_size: self.active_font_size,
                bold: self.active_bold,
                italic: self.active_italic,
                underline: self.active_underline,
                color: self.active_color,
            });
        }

        pub fn new_paragraph(&mut self) {
            let inherited_align = self
                .paragraphs
                .get(self.current_para)
                .map(|p| p.alignment)
                .unwrap_or(ParagraphAlign::Left);
            let inherited_bullet = self
                .paragraphs
                .get(self.current_para)
                .map(|p| p.bulleted)
                .unwrap_or(false);
            self.paragraphs.push(WordPadParagraph {
                alignment: inherited_align,
                bulleted: inherited_bullet,
                left_indent_twips: self.ruler.left_indent_twips,
                first_line_indent_twips: self.ruler.first_line_indent_twips,
                right_indent_twips: 0,
                runs: Vec::new(),
            });
            self.current_para = self.paragraphs.len() - 1;
        }

        pub fn set_alignment(&mut self, align: ParagraphAlign) {
            if let Some(p) = self.paragraphs.get_mut(self.current_para) {
                p.alignment = align;
            }
        }

        pub fn toggle_bullets(&mut self) {
            if let Some(p) = self.paragraphs.get_mut(self.current_para) {
                p.bulleted = !p.bulleted;
            }
        }

        pub fn select_color_id(&mut self, color_cmd_id: u16) -> bool {
            for &(_, id, rgb) in &COLOR_MENU {
                if id == color_cmd_id {
                    self.active_color = rgb;
                    return true;
                }
            }
            false
        }

        /// Find first matching `(paragraph_index, byte_offset)` from `start_para`.
        pub fn find_text(&mut self, needle: &str, match_case: bool) -> Option<(usize, usize)> {
            self.last_find = needle.to_string();
            self.match_case = match_case;
            if needle.is_empty() {
                return None;
            }
            let needle_cmp = if match_case {
                needle.to_string()
            } else {
                needle.to_ascii_lowercase()
            };
            for (pi, para) in self.paragraphs.iter().enumerate() {
                let plain = para.plain_text();
                let hay = if match_case {
                    plain
                } else {
                    plain.to_ascii_lowercase()
                };
                if let Some(pos) = hay.find(&needle_cmp) {
                    return Some((pi, pos));
                }
            }
            None
        }

        /// Replace all occurrences across all rich-text runs.
        pub fn replace_all(&mut self, needle: &str, replacement: &str, match_case: bool) -> usize {
            if needle.is_empty() {
                return 0;
            }
            let needle_cmp = if match_case {
                needle.to_string()
            } else {
                needle.to_ascii_lowercase()
            };
            let mut total = 0usize;
            for para in &mut self.paragraphs {
                for run in &mut para.runs {
                    let hay = if match_case {
                        run.text.clone()
                    } else {
                        run.text.to_ascii_lowercase()
                    };
                    let mut out = String::with_capacity(run.text.len());
                    let mut cursor = 0usize;
                    let mut replaced = 0usize;
                    while let Some(rel) = hay[cursor..].find(&needle_cmp) {
                        let start = cursor + rel;
                        out.push_str(&run.text[cursor..start]);
                        out.push_str(replacement);
                        cursor = start + needle.len();
                        replaced += 1;
                    }
                    if replaced > 0 {
                        out.push_str(&run.text[cursor..]);
                        run.text = out;
                        total += replaced;
                    }
                }
            }
            total
        }

        /// Insert a chosen Date/Time format string at the current paragraph.
        pub fn insert_date_time(&mut self, formatted: &str) {
            self.append_text(formatted);
        }

        /// Dispatch a WordPad command ID (`WM_COMMAND`).
        pub fn dispatch_command(&mut self, cmd_id: u16) -> bool {
            match cmd_id {
                cmd::ID_VIEW_TOOLBAR => {
                    self.show_toolbar = !self.show_toolbar;
                    true
                }
                cmd::ID_VIEW_FORMATBAR => {
                    self.show_format_bar = !self.show_format_bar;
                    true
                }
                cmd::ID_VIEW_RULER => {
                    self.show_ruler = !self.show_ruler;
                    true
                }
                cmd::ID_VIEW_STATUS_BAR => {
                    self.show_status_bar = !self.show_status_bar;
                    true
                }
                cmd::ID_CHAR_BOLD => {
                    self.active_bold = !self.active_bold;
                    true
                }
                cmd::ID_CHAR_ITALIC => {
                    self.active_italic = !self.active_italic;
                    true
                }
                cmd::ID_CHAR_UNDERLINE => {
                    self.active_underline = !self.active_underline;
                    true
                }
                cmd::ID_PARA_LEFT => {
                    self.set_alignment(ParagraphAlign::Left);
                    true
                }
                cmd::ID_PARA_CENTER => {
                    self.set_alignment(ParagraphAlign::Center);
                    true
                }
                cmd::ID_PARA_RIGHT => {
                    self.set_alignment(ParagraphAlign::Right);
                    true
                }
                cmd::ID_INSERT_BULLET => {
                    self.toggle_bullets();
                    true
                }
                id if (cmd::ID_COLOR0..=cmd::ID_COLOR16).contains(&id) => self.select_color_id(id),
                _ => false,
            }
        }

        /// Emit NT 5.1 WordPad client draw calls (Menu, Toolbar, Format Bar, Ruler, Document, Status Bar).
        pub fn render(&self, width: i32, height: i32) -> Vec<EditorDrawCall> {
            let mut calls = Vec::new();
            let mut y = 0;

            let menu_h = 19;
            calls.push(EditorDrawCall::MenuBar {
                rect: Rect::new(0, y, width, menu_h),
                top_labels: MAIN_MENU.iter().map(|m| m.label.to_string()).collect(),
            });
            y += menu_h;

            if self.show_toolbar {
                let tb_h = 26;
                calls.push(EditorDrawCall::FillRect {
                    rect: Rect::new(0, y, width, tb_h),
                    color: Rgb::new(236, 233, 216),
                });
                let mut bx = 4;
                for &btn_id in &TOOLBAR_BUTTONS {
                    if btn_id == cmd::ID_SEPARATOR {
                        bx += 6;
                    } else {
                        calls.push(EditorDrawCall::ToolButton {
                            rect: Rect::new(bx, y + 2, 23, 22),
                            command_id: btn_id,
                            label: format!("TB_{btn_id:#X}"),
                            pressed: false,
                            enabled: true,
                        });
                        bx += 23;
                    }
                }
                y += tb_h;
            }

            if self.show_format_bar {
                let fb_h = 26;
                calls.push(EditorDrawCall::FillRect {
                    rect: Rect::new(0, y, width, fb_h),
                    color: Rgb::new(236, 233, 216),
                });
                // Font face combo (IDC_FONTNAME) and font size combo (IDC_FONTSIZE)
                calls.push(EditorDrawCall::ToolButton {
                    rect: Rect::new(4, y + 2, 130, 22),
                    command_id: dlg::IDC_FONTNAME,
                    label: self.active_font_face.clone(),
                    pressed: false,
                    enabled: true,
                });
                calls.push(EditorDrawCall::ToolButton {
                    rect: Rect::new(140, y + 2, 46, 22),
                    command_id: dlg::IDC_FONTSIZE,
                    label: format!("{}", self.active_font_size),
                    pressed: false,
                    enabled: true,
                });
                let cur_align = self
                    .paragraphs
                    .get(self.current_para)
                    .map(|p| p.alignment)
                    .unwrap_or(ParagraphAlign::Left);
                let cur_bullet = self
                    .paragraphs
                    .get(self.current_para)
                    .map(|p| p.bulleted)
                    .unwrap_or(false);
                let mut bx = 194;
                for &btn_id in &FORMATBAR_BUTTONS {
                    if btn_id == cmd::ID_SEPARATOR {
                        bx += 6;
                    } else {
                        let pressed = match btn_id {
                            cmd::ID_CHAR_BOLD => self.active_bold,
                            cmd::ID_CHAR_ITALIC => self.active_italic,
                            cmd::ID_CHAR_UNDERLINE => self.active_underline,
                            cmd::ID_PARA_LEFT => cur_align == ParagraphAlign::Left,
                            cmd::ID_PARA_CENTER => cur_align == ParagraphAlign::Center,
                            cmd::ID_PARA_RIGHT => cur_align == ParagraphAlign::Right,
                            cmd::ID_INSERT_BULLET => cur_bullet,
                            _ => false,
                        };
                        calls.push(EditorDrawCall::ToolButton {
                            rect: Rect::new(bx, y + 2, 23, 22),
                            command_id: btn_id,
                            label: format!("FB_{btn_id}"),
                            pressed,
                            enabled: true,
                        });
                        bx += 23;
                    }
                }
                y += fb_h;
            }

            if self.show_ruler {
                let rh = self.ruler.height_px;
                calls.push(EditorDrawCall::FillRect {
                    rect: Rect::new(0, y, width, rh),
                    color: Rgb::new(255, 255, 255),
                });
                // 96 DPI: 1 inch = 96 px, ticks every 1/8 inch (12 px) across 0..=inches_max.
                let total_eighths = (self.ruler.inches_max as i32) * 8;
                for eighth in 0..=total_eighths {
                    let tx = 8 + eighth * 12;
                    let (th, label) = if eighth % 8 == 0 {
                        let inch = eighth / 8;
                        (10, if inch > 0 { Some(format!("{inch}")) } else { None })
                    } else if eighth % 4 == 0 {
                        (7, None)
                    } else {
                        (4, None)
                    };
                    calls.push(EditorDrawCall::RulerTick {
                        x: tx,
                        y: y + rh - th,
                        height: th,
                        label,
                    });
                }
                y += rh;
            }

            let status_h = if self.show_status_bar { 20 } else { 0 };
            let doc_h = (height - y - status_h).max(0);
            calls.push(EditorDrawCall::FillRect {
                rect: Rect::new(0, y, width, doc_h),
                color: Rgb::new(255, 255, 255),
            });

            let mut py = y + 6;
            for para in &self.paragraphs {
                let mut px = 12 + (para.left_indent_twips / 15);
                if para.bulleted {
                    calls.push(EditorDrawCall::DrawText {
                        x: px,
                        y: py,
                        text: "* ".to_string(),
                        color: Rgb::new(0, 0, 0),
                        bold: true,
                        italic: false,
                        underline: false,
                        font_face: "Symbol".to_string(),
                        point_size: 10,
                    });
                    px += 14;
                }
                for run in &para.runs {
                    calls.push(EditorDrawCall::DrawText {
                        x: px,
                        y: py,
                        text: run.text.clone(),
                        color: run.color,
                        bold: run.bold,
                        italic: run.italic,
                        underline: run.underline,
                        font_face: run.font_face.clone(),
                        point_size: run.point_size,
                    });
                    px += (run.text.len() as i32) * 7;
                }
                py += 18;
            }

            if self.show_status_bar {
                calls.push(EditorDrawCall::StatusBar {
                    rect: Rect::new(0, height - status_h, width, status_h),
                    panes: vec![
                        "For Help, press F1".to_string(),
                        "CAP".to_string(),
                        "NUM".to_string(),
                    ],
                });
            }

            calls
        }
    }
}

// ============================================================================
// 3. PAINT (NT 5.1 XP SP1: mspaint.rc / resource.h / toolbox.cpp / colorsrc.cpp / bar.cpp)
// ============================================================================

pub mod mspaint {
    use super::*;

    /// Exact command IDs from `mspaint/resource.h` and `afxres.h`.
    pub mod cmd {
        pub use super::afx_id::{
            ID_APP_ABOUT, ID_APP_EXIT, ID_EDIT_CLEAR, ID_EDIT_COPY, ID_EDIT_CUT, ID_EDIT_PASTE,
            ID_EDIT_REDO, ID_EDIT_SELECT_ALL, ID_EDIT_UNDO, ID_FILE_MRU_FILE1, ID_FILE_NEW,
            ID_FILE_OPEN, ID_FILE_PAGE_SETUP, ID_FILE_PRINT, ID_FILE_PRINT_PREVIEW, ID_FILE_SAVE,
            ID_FILE_SAVE_AS, ID_HELP, ID_VIEW_STATUS_BAR,
        };

        // 16 Toolbox tool IDs (mspaint/resource.h & toolbox.cpp)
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

        // Brush sizing & color commands
        pub const IDMX_SMALLERBRUSH: u16 = 6810;
        pub const IDMX_LARGERBRUSH: u16 = 6811;
        pub const IDM_TGLOPAQUE: u16 = 6868;
        pub const IDM_EDITCOLORS: u16 = 6869;

        // File/Edit/View/Image commands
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
    }

    /// Exact dialog and control IDs from `mspaint/resource.h`.
    pub mod dlg {
        pub const IDD_IMAGE_ATTRIBUTES: u16 = 105;
        pub const IDD_VIEW_ZOOM: u16 = 108;
        pub const IDD_FLIP_ROTATE: u16 = 112;
        pub const IDD_STRETCH_SKEW: u16 = 113;

        pub const IDC_WIDTH: u16 = 264;
        pub const IDC_HEIGHT: u16 = 266;
        pub const IDC_DEFAULT: u16 = 280;

        pub const IDC_STRETCH_HORZ_PERCENT: u16 = 1019;
        pub const IDC_STRETCH_VERT_PERCENT: u16 = 1020;
        pub const IDC_SKEW_HORZ_DEGREES: u16 = 1021;
        pub const IDC_SKEW_VERT_DEGREES: u16 = 1022;

        pub const IDC_INCHES: u16 = 1028;
        pub const IDC_CENTIMETERS: u16 = 1029;
        pub const IDC_PIXELS: u16 = 1030;
        pub const IDC_MONOCHROME: u16 = 1079;
        pub const IDC_COLORS: u16 = 1080;

        pub const IDC_HORIZONTAL: u16 = 1087;
        pub const IDC_VERTICAL: u16 = 1088;
        pub const IDC_BY_ANGLE: u16 = 1089;
        pub const IDC_90_DEG: u16 = 1090;
        pub const IDC_180_DEG: u16 = 1091;
        pub const IDC_270_DEG: u16 = 1092;
    }

    /// Exact 2x8 16-tool toolbox layout from `mspaint/toolbox.cpp` `rgidm[]` (lines 47-72).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct ToolSlot {
        pub row: u8,
        pub col: u8,
        pub id: u16,
        pub name: &'static str,
    }

    pub const TOOLBOX_2X8: [ToolSlot; 16] = [
        ToolSlot { row: 0, col: 0, id: cmd::IDMB_PICKRGNTOOL, name: "Free-Form Select" },
        ToolSlot { row: 0, col: 1, id: cmd::IDMB_PICKTOOL, name: "Select" },
        ToolSlot { row: 1, col: 0, id: cmd::IDMB_ERASERTOOL, name: "Eraser/Color Eraser" },
        ToolSlot { row: 1, col: 1, id: cmd::IDMB_FILLTOOL, name: "Fill With Color" },
        ToolSlot { row: 2, col: 0, id: cmd::IDMY_PICKCOLOR, name: "Pick Color" },
        ToolSlot { row: 2, col: 1, id: cmd::IDMB_ZOOMTOOL, name: "Magnifier" },
        ToolSlot { row: 3, col: 0, id: cmd::IDMB_PENCILTOOL, name: "Pencil" },
        ToolSlot { row: 3, col: 1, id: cmd::IDMB_CBRUSHTOOL, name: "Brush" },
        ToolSlot { row: 4, col: 0, id: cmd::IDMB_AIRBSHTOOL, name: "Airbrush" },
        ToolSlot { row: 4, col: 1, id: cmd::IDMX_TEXTTOOL, name: "Text" },
        ToolSlot { row: 5, col: 0, id: cmd::IDMB_LINETOOL, name: "Line" },
        ToolSlot { row: 5, col: 1, id: cmd::IDMB_CURVETOOL, name: "Curve" },
        ToolSlot { row: 6, col: 0, id: cmd::IDMB_RECTTOOL, name: "Rectangle" },
        ToolSlot { row: 6, col: 1, id: cmd::IDMB_POLYGONTOOL, name: "Polygon" },
        ToolSlot { row: 7, col: 0, id: cmd::IDMB_ELLIPSETOOL, name: "Ellipse" },
        ToolSlot { row: 7, col: 1, id: cmd::IDMB_RNDRECTTOOL, name: "Rounded Rectangle" },
    ];

    /// Exact 28-color 2x14 bottom palette from `mspaint/colorsrc.cpp` `colorColorsDef[]` (lines 63-94).
    /// Row 0: indices 0..14 (darker tones). Row 1: indices 14..28 (brighter tones).
    pub const PALETTE_28: [Rgb; 28] = [
        // Top row (0..13)
        Rgb::new(0, 0, 0),       // Black
        Rgb::new(128, 128, 128), // Dark Gray
        Rgb::new(128, 0, 0),     // Dark Red
        Rgb::new(128, 128, 0),   // Pea Green
        Rgb::new(0, 128, 0),     // Dark Green
        Rgb::new(0, 128, 128),   // Slate
        Rgb::new(0, 0, 128),     // Dark Blue
        Rgb::new(128, 0, 128),   // Lavender
        Rgb::new(128, 128, 64),
        Rgb::new(0, 64, 64),
        Rgb::new(0, 128, 255),
        Rgb::new(0, 64, 128),
        Rgb::new(128, 0, 255),
        Rgb::new(128, 64, 0),
        // Bottom row (14..27)
        Rgb::new(255, 255, 255), // White
        Rgb::new(192, 192, 192), // Light Gray
        Rgb::new(255, 0, 0),     // Bright Red
        Rgb::new(255, 255, 0),   // Yellow
        Rgb::new(0, 255, 0),     // Bright Green
        Rgb::new(0, 255, 255),   // Cyan
        Rgb::new(0, 0, 255),     // Bright Blue
        Rgb::new(255, 0, 255),   // Magenta
        Rgb::new(255, 255, 128),
        Rgb::new(0, 255, 128),
        Rgb::new(128, 255, 255),
        Rgb::new(128, 128, 255),
        Rgb::new(255, 0, 128),
        Rgb::new(255, 128, 64),
    ];

    static FILE_MENU: &[MenuItemSpec] = &[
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
        MenuItemSpec::cmd(cmd::ID_FILE_SETASWALLPAPER_T, "Set As &Background (Tiled)", ""),
        MenuItemSpec::cmd(cmd::ID_FILE_SETASWALLPAPER_C, "Set As Bac&kground (Centered)", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd_grayed(cmd::ID_FILE_MRU_FILE1, "Recent File", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_APP_EXIT, "E&xit", "Alt+F4"),
    ];

    static EDIT_MENU: &[MenuItemSpec] = &[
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

    static ZOOM_SUBMENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_VIEW_ZOOM_100, "&Normal Size", "Ctrl+PgUp"),
        MenuItemSpec::cmd(cmd::ID_VIEW_ZOOM_400, "&Large Size", "Ctrl+PgDn"),
        MenuItemSpec::cmd(cmd::ID_VIEW_ZOOM, "C&ustom...", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_VIEW_GRID, "Show &Grid", "Ctrl+G"),
        MenuItemSpec::cmd(cmd::ID_VIEW_THUMBNAIL, "Show T&humbnail", ""),
    ];

    static VIEW_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_VIEW_TOOL_BOX, "&Tool Box", "Ctrl+T"),
        MenuItemSpec::cmd(cmd::ID_VIEW_COLOR_BOX, "&Color Box", "Ctrl+L"),
        MenuItemSpec::cmd(cmd::ID_VIEW_STATUS_BAR, "&Status Bar", ""),
        MenuItemSpec::cmd(cmd::ID_VIEW_TEXT_TOOLBAR, "T&ext Toolbar", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::popup("&Zoom", ZOOM_SUBMENU),
        MenuItemSpec::cmd(cmd::ID_VIEW_VIEW_PICTURE, "&View Bitmap", "Ctrl+F"),
    ];

    static IMAGE_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_IMAGE_FLIP_ROTATE, "&Flip/Rotate...", "Ctrl+R"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_STRETCH_SKEW, "&Stretch/Skew...", "Ctrl+W"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_INVERT_COLORS, "&Invert Colors", "Ctrl+I"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_ATTRIBUTES, "&Attributes...", "Ctrl+E"),
        MenuItemSpec::cmd(cmd::ID_IMAGE_CLEAR_IMAGE, "&Clear Image", "Ctrl+Shft+N"),
        MenuItemSpec::cmd(cmd::IDM_TGLOPAQUE, "&Draw Opaque", ""),
    ];

    static COLORS_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::IDM_EDITCOLORS, "&Edit Colors...", ""),
    ];

    static HELP_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::cmd(cmd::ID_HELP, "&Help Topics", ""),
        MenuItemSpec::sep(),
        MenuItemSpec::cmd(cmd::ID_APP_ABOUT, "&About Paint", ""),
    ];

    /// Exact `ID_MAINFRAME` menu from `mspaint.rc`.
    pub static MAIN_MENU: &[MenuItemSpec] = &[
        MenuItemSpec::popup("&File", FILE_MENU),
        MenuItemSpec::popup("&Edit", EDIT_MENU),
        MenuItemSpec::popup("&View", VIEW_MENU),
        MenuItemSpec::popup("&Image", IMAGE_MENU),
        MenuItemSpec::popup("&Colors", COLORS_MENU),
        MenuItemSpec::popup("&Help", HELP_MENU),
    ];

    /// Exact `ID_MAINFRAME` accelerator table from `mspaint.rc`.
    pub static MAIN_ACCEL: &[AcceleratorEntry] = &[
        AcceleratorEntry::new(b'A' as u16, cmd::ID_EDIT_SELECT_ALL, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'C' as u16, cmd::ID_EDIT_COPY, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'E' as u16, cmd::ID_IMAGE_ATTRIBUTES, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'F' as u16, cmd::ID_VIEW_VIEW_PICTURE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'G' as u16, cmd::ID_VIEW_GRID, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'I' as u16, cmd::ID_IMAGE_INVERT_COLORS, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'L' as u16, cmd::ID_VIEW_COLOR_BOX, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'N' as u16, cmd::ID_FILE_NEW, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'N' as u16, cmd::ID_IMAGE_CLEAR_IMAGE, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'O' as u16, cmd::ID_FILE_OPEN, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'P' as u16, cmd::ID_FILE_PRINT, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'R' as u16, cmd::ID_IMAGE_FLIP_ROTATE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'S' as u16, cmd::ID_FILE_SAVE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'T' as u16, cmd::ID_VIEW_TOOL_BOX, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'V' as u16, cmd::ID_EDIT_PASTE, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_ADD, cmd::IDMX_LARGERBRUSH, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_BACK, cmd::ID_EDIT_UNDO, accel_flags::VIRTKEY | accel_flags::ALT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::ID_EDIT_CLEAR, accel_flags::VIRTKEY | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_DELETE, cmd::ID_EDIT_CUT, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_ESCAPE, cmd::ID_ESCAPE, accel_flags::VIRTKEY | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'Y' as u16, cmd::ID_EDIT_REDO, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::ID_EDIT_COPY, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_INSERT, cmd::ID_EDIT_PASTE, accel_flags::VIRTKEY | accel_flags::SHIFT | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_NEXT, cmd::ID_VIEW_ZOOM_400, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_PRIOR, cmd::ID_VIEW_ZOOM_100, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(vk::VK_SUBTRACT, cmd::IDMX_SMALLERBRUSH, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'W' as u16, cmd::ID_IMAGE_STRETCH_SKEW, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'X' as u16, cmd::ID_EDIT_CUT, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
        AcceleratorEntry::new(b'Z' as u16, cmd::ID_EDIT_UNDO, accel_flags::VIRTKEY | accel_flags::CONTROL | accel_flags::NOINVERT),
    ];

    static ATTRIBUTES_CONTROLS: &[DialogControlSpec] = &[
        DialogControlSpec::new(dlg::IDC_WIDTH, "Edit", "", 42, 42, 32, 12),
        DialogControlSpec::new(dlg::IDC_HEIGHT, "Edit", "", 123, 42, 32, 12),
        DialogControlSpec::new(dlg::IDC_INCHES, "Button", "&Inches", 13, 70, 38, 10),
        DialogControlSpec::new(dlg::IDC_CENTIMETERS, "Button", "C&m", 63, 70, 28, 10),
        DialogControlSpec::new(dlg::IDC_PIXELS, "Button", "&Pixels", 105, 70, 34, 10),
        DialogControlSpec::new(dlg::IDC_MONOCHROME, "Button", "&Black and white", 13, 102, 66, 10),
        DialogControlSpec::new(dlg::IDC_COLORS, "Button", "Co&lors", 105, 102, 36, 10),
        DialogControlSpec::new(dlg_id::IDOK, "Button", "OK", 176, 7, 50, 14),
        DialogControlSpec::new(dlg_id::IDCANCEL, "Button", "Cancel", 176, 24, 50, 14),
        DialogControlSpec::new(dlg::IDC_DEFAULT, "Button", "&Default", 176, 41, 50, 14),
    ];

    /// Exact `IDD_IMAGE_ATTRIBUTES` from `mspaint.rc`.
    pub static ATTRIBUTES_DIALOG: DialogSpec = DialogSpec {
        id: dlg::IDD_IMAGE_ATTRIBUTES,
        caption: "Attributes",
        width_dlu: 234,
        height_dlu: 122,
        font_name: "MS Shell Dlg",
        font_size: 8,
        controls: ATTRIBUTES_CONTROLS,
    };

    static FLIP_ROTATE_CONTROLS: &[DialogControlSpec] = &[
        DialogControlSpec::new(dlg::IDC_HORIZONTAL, "Button", "&Flip horizontal", 13, 20, 77, 9),
        DialogControlSpec::new(dlg::IDC_VERTICAL, "Button", "Flip &vertical", 13, 33, 72, 9),
        DialogControlSpec::new(dlg::IDC_BY_ANGLE, "Button", "&Rotate by angle", 13, 46, 72, 9),
        DialogControlSpec::new(dlg::IDC_90_DEG, "Button", "&90", 49, 60, 30, 10),
        DialogControlSpec::new(dlg::IDC_180_DEG, "Button", "&180", 49, 73, 31, 10),
        DialogControlSpec::new(dlg::IDC_270_DEG, "Button", "&270", 49, 86, 33, 10),
        DialogControlSpec::new(dlg_id::IDOK, "Button", "OK", 142, 7, 50, 14),
        DialogControlSpec::new(dlg_id::IDCANCEL, "Button", "Cancel", 142, 24, 50, 14),
    ];

    /// Exact `IDD_FLIP_ROTATE` from `mspaint.rc`.
    pub static FLIP_ROTATE_DIALOG: DialogSpec = DialogSpec {
        id: dlg::IDD_FLIP_ROTATE,
        caption: "Flip and Rotate",
        width_dlu: 200,
        height_dlu: 107,
        font_name: "MS Shell Dlg",
        font_size: 8,
        controls: FLIP_ROTATE_CONTROLS,
    };

    static STRETCH_SKEW_CONTROLS: &[DialogControlSpec] = &[
        DialogControlSpec::new(dlg::IDC_STRETCH_HORZ_PERCENT, "Edit", "100", 95, 26, 32, 12),
        DialogControlSpec::new(dlg::IDC_STRETCH_VERT_PERCENT, "Edit", "100", 95, 50, 32, 12),
        DialogControlSpec::new(dlg::IDC_SKEW_HORZ_DEGREES, "Edit", "0", 95, 96, 32, 12),
        DialogControlSpec::new(dlg::IDC_SKEW_VERT_DEGREES, "Edit", "0", 95, 120, 32, 12),
        DialogControlSpec::new(dlg_id::IDOK, "Button", "OK", 175, 7, 50, 14),
        DialogControlSpec::new(dlg_id::IDCANCEL, "Button", "Cancel", 175, 24, 50, 14),
    ];

    /// Exact `IDD_STRETCH_SKEW` from `mspaint.rc`.
    pub static STRETCH_SKEW_DIALOG: DialogSpec = DialogSpec {
        id: dlg::IDD_STRETCH_SKEW,
        caption: "Stretch and Skew",
        width_dlu: 232,
        height_dlu: 150,
        font_name: "MS Shell Dlg",
        font_size: 8,
        controls: STRETCH_SKEW_CONTROLS,
    };

    /// Flip/Rotate transform modes (`IDD_FLIP_ROTATE`).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum FlipRotateOp {
        FlipHorizontal,
        FlipVertical,
        Rotate90,
        Rotate180,
        Rotate270,
    }

    /// Units selector in `IDD_IMAGE_ATTRIBUTES`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum AttributeUnits {
        Inches,
        Centimeters,
        Pixels,
    }

    /// Full NT 5.1 Paint runtime state.
    #[derive(Debug, Clone)]
    pub struct PaintState {
        pub canvas_width: usize,
        pub canvas_height: usize,
        pub pixels: Vec<Rgb>,
        pub palette: [Rgb; 28],
        pub fg_color: Rgb,
        pub bg_color: Rgb,
        pub active_tool: u16,
        pub show_toolbox: bool,
        pub show_colorbox: bool,
        pub show_status_bar: bool,
        pub show_grid: bool,
        pub draw_opaque: bool,
        pub zoom_percent: u16,
        pub units: AttributeUnits,
        pub monochrome: bool,
        pub cursor_pos: Option<(i32, i32)>,
        pub selection_rect: Option<Rect>,
    }

    impl PaintState {
        pub fn new(width: usize, height: usize) -> Self {
            let w = width.max(1);
            let h = height.max(1);
            let bg = PALETTE_28[14]; // White
            let fg = PALETTE_28[0]; // Black
            Self {
                canvas_width: w,
                canvas_height: h,
                pixels: vec![bg; w * h],
                palette: PALETTE_28,
                fg_color: fg,
                bg_color: bg,
                active_tool: cmd::IDMB_PENCILTOOL,
                show_toolbox: true,
                show_colorbox: true,
                show_status_bar: true,
                show_grid: false,
                draw_opaque: true,
                zoom_percent: 100,
                units: AttributeUnits::Pixels,
                monochrome: false,
                cursor_pos: None,
                selection_rect: None,
            }
        }

        pub fn pixel(&self, x: usize, y: usize) -> Option<Rgb> {
            if x < self.canvas_width && y < self.canvas_height {
                Some(self.pixels[y * self.canvas_width + x])
            } else {
                None
            }
        }

        pub fn set_pixel(&mut self, x: usize, y: usize, color: Rgb) {
            if x < self.canvas_width && y < self.canvas_height {
                self.pixels[y * self.canvas_width + x] = color;
            }
        }

        /// Left-click a palette swatch (0..28) to set foreground color.
        pub fn select_fg_palette(&mut self, index: usize) -> bool {
            if index < self.palette.len() {
                self.fg_color = self.palette[index];
                true
            } else {
                false
            }
        }

        /// Right-click a palette swatch (0..28) to set background color.
        pub fn select_bg_palette(&mut self, index: usize) -> bool {
            if index < self.palette.len() {
                self.bg_color = self.palette[index];
                true
            } else {
                false
            }
        }

        /// Select one of the 16 tools in `TOOLBOX_2X8`.
        pub fn select_tool(&mut self, tool_id: u16) -> bool {
            if TOOLBOX_2X8.iter().any(|t| t.id == tool_id) {
                self.active_tool = tool_id;
                true
            } else {
                false
            }
        }

        /// `Image -> Attributes...` (`Ctrl+E`): resize canvas, preserving overlap and filling new space with `bg_color`.
        pub fn apply_attributes(
            &mut self,
            new_width: usize,
            new_height: usize,
            units: AttributeUnits,
            monochrome: bool,
        ) -> bool {
            if new_width == 0 || new_height == 0 {
                return false;
            }
            let mut next = vec![self.bg_color; new_width * new_height];
            let copy_w = self.canvas_width.min(new_width);
            let copy_h = self.canvas_height.min(new_height);
            for y in 0..copy_h {
                for x in 0..copy_w {
                    let mut c = self.pixels[y * self.canvas_width + x];
                    if monochrome {
                        let lum = ((c.r as u32) * 30 + (c.g as u32) * 59 + (c.b as u32) * 11) / 100;
                        c = if lum >= 128 {
                            Rgb::new(255, 255, 255)
                        } else {
                            Rgb::new(0, 0, 0)
                        };
                    }
                    next[y * new_width + x] = c;
                }
            }
            self.canvas_width = new_width;
            self.canvas_height = new_height;
            self.pixels = next;
            self.units = units;
            self.monochrome = monochrome;
            true
        }

        /// `Image -> Flip/Rotate...` (`Ctrl+R`).
        pub fn apply_flip_rotate(&mut self, op: FlipRotateOp) {
            let w = self.canvas_width;
            let h = self.canvas_height;
            match op {
                FlipRotateOp::FlipHorizontal => {
                    for y in 0..h {
                        for x in 0..(w / 2) {
                            let a = y * w + x;
                            let b = y * w + (w - 1 - x);
                            self.pixels.swap(a, b);
                        }
                    }
                }
                FlipRotateOp::FlipVertical => {
                    for y in 0..(h / 2) {
                        for x in 0..w {
                            let a = y * w + x;
                            let b = (h - 1 - y) * w + x;
                            self.pixels.swap(a, b);
                        }
                    }
                }
                FlipRotateOp::Rotate180 => {
                    self.pixels.reverse();
                }
                FlipRotateOp::Rotate90 => {
                    let new_w = h;
                    let new_h = w;
                    let mut out = vec![self.bg_color; new_w * new_h];
                    for y in 0..h {
                        for x in 0..w {
                            let nx = h - 1 - y;
                            let ny = x;
                            out[ny * new_w + nx] = self.pixels[y * w + x];
                        }
                    }
                    self.canvas_width = new_w;
                    self.canvas_height = new_h;
                    self.pixels = out;
                }
                FlipRotateOp::Rotate270 => {
                    let new_w = h;
                    let new_h = w;
                    let mut out = vec![self.bg_color; new_w * new_h];
                    for y in 0..h {
                        for x in 0..w {
                            let nx = y;
                            let ny = w - 1 - x;
                            out[ny * new_w + nx] = self.pixels[y * w + x];
                        }
                    }
                    self.canvas_width = new_w;
                    self.canvas_height = new_h;
                    self.pixels = out;
                }
            }
        }

        /// `Image -> Stretch/Skew...` (`Ctrl+W`): NT 5.1 validates stretch 1..=500% and skew -89..=89 deg.
        pub fn apply_stretch_skew(
            &mut self,
            stretch_h_pct: u16,
            stretch_v_pct: u16,
            skew_h_deg: i16,
            skew_v_deg: i16,
        ) -> bool {
            if !(1..=500).contains(&stretch_h_pct)
                || !(1..=500).contains(&stretch_v_pct)
                || !(-89..=89).contains(&skew_h_deg)
                || !(-89..=89).contains(&skew_v_deg)
            {
                return false;
            }
            if stretch_h_pct != 100 || stretch_v_pct != 100 {
                let new_w = ((self.canvas_width * (stretch_h_pct as usize) + 50) / 100).max(1);
                let new_h = ((self.canvas_height * (stretch_v_pct as usize) + 50) / 100).max(1);
                let mut out = vec![self.bg_color; new_w * new_h];
                for ny in 0..new_h {
                    let sy = (ny * self.canvas_height) / new_h;
                    for nx in 0..new_w {
                        let sx = (nx * self.canvas_width) / new_w;
                        out[ny * new_w + nx] = self.pixels[sy * self.canvas_width + sx];
                    }
                }
                self.canvas_width = new_w;
                self.canvas_height = new_h;
                self.pixels = out;
            }
            // Horizontal shear approximation using fixed-point tan(deg) ~= deg * 1745 / 100000.
            if skew_h_deg != 0 {
                let abs_deg = skew_h_deg.unsigned_abs() as usize;
                let extra_w = (self.canvas_height * abs_deg * 1745) / 100_000;
                let new_w = self.canvas_width + extra_w;
                let mut out = vec![self.bg_color; new_w * self.canvas_height];
                for y in 0..self.canvas_height {
                    let row_from_bottom = if skew_h_deg > 0 {
                        self.canvas_height - 1 - y
                    } else {
                        y
                    };
                    let shift = (row_from_bottom * abs_deg * 1745) / 100_000;
                    for x in 0..self.canvas_width {
                        let nx = x + shift;
                        if nx < new_w {
                            out[y * new_w + nx] = self.pixels[y * self.canvas_width + x];
                        }
                    }
                }
                self.canvas_width = new_w;
                self.pixels = out;
            }
            if skew_v_deg != 0 {
                let abs_deg = skew_v_deg.unsigned_abs() as usize;
                let extra_h = (self.canvas_width * abs_deg * 1745) / 100_000;
                let new_h = self.canvas_height + extra_h;
                let mut out = vec![self.bg_color; self.canvas_width * new_h];
                for x in 0..self.canvas_width {
                    let col_offset = if skew_v_deg > 0 {
                        x
                    } else {
                        self.canvas_width - 1 - x
                    };
                    let shift = (col_offset * abs_deg * 1745) / 100_000;
                    for y in 0..self.canvas_height {
                        let ny = y + shift;
                        if ny < new_h {
                            out[ny * self.canvas_width + x] =
                                self.pixels[y * self.canvas_width + x];
                        }
                    }
                }
                self.canvas_height = new_h;
                self.pixels = out;
            }
            true
        }

        /// `Image -> Invert Colors` (`Ctrl+I`): inverts active selection if present, else entire canvas.
        pub fn invert_colors(&mut self) {
            if let Some(sel) = self.selection_rect {
                let x0 = sel.x.max(0) as usize;
                let y0 = sel.y.max(0) as usize;
                let x1 = (sel.x + sel.w).max(0).min(self.canvas_width as i32) as usize;
                let y1 = (sel.y + sel.h).max(0).min(self.canvas_height as i32) as usize;
                for y in y0..y1 {
                    for x in x0..x1 {
                        let idx = y * self.canvas_width + x;
                        self.pixels[idx] = self.pixels[idx].invert();
                    }
                }
            } else {
                for px in &mut self.pixels {
                    *px = px.invert();
                }
            }
        }

        /// `Image -> Clear Image` (`Ctrl+Shift+N`): fills canvas with `bg_color`.
        pub fn clear_image(&mut self) {
            for px in &mut self.pixels {
                *px = self.bg_color;
            }
        }

        /// Live status bar coordinates pane (`IDS_POS_SEPARATOR = ","`, `bar.cpp`).
        pub fn status_pos_text(&self) -> String {
            match self.cursor_pos {
                Some((x, y)) => format!("{x},{y}"),
                None => String::new(),
            }
        }

        /// Live status bar selection/drag size pane (`IDS_SIZE_SEPARATOR = "x"`, `bar.cpp`).
        pub fn status_size_text(&self) -> String {
            match self.selection_rect {
                Some(r) => format!("{}x{}", r.w, r.h),
                None => String::new(),
            }
        }

        /// Dispatch a Paint `WM_COMMAND` ID.
        pub fn dispatch_command(&mut self, cmd_id: u16) -> bool {
            match cmd_id {
                cmd::ID_VIEW_TOOL_BOX => {
                    self.show_toolbox = !self.show_toolbox;
                    true
                }
                cmd::ID_VIEW_COLOR_BOX => {
                    self.show_colorbox = !self.show_colorbox;
                    true
                }
                cmd::ID_VIEW_STATUS_BAR => {
                    self.show_status_bar = !self.show_status_bar;
                    true
                }
                cmd::ID_VIEW_GRID => {
                    self.show_grid = !self.show_grid;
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
                cmd::IDM_TGLOPAQUE => {
                    self.draw_opaque = !self.draw_opaque;
                    true
                }
                cmd::ID_IMAGE_INVERT_COLORS => {
                    self.invert_colors();
                    true
                }
                cmd::ID_IMAGE_CLEAR_IMAGE => {
                    self.clear_image();
                    true
                }
                id => self.select_tool(id),
            }
        }

        /// Emit NT 5.1 Paint client draw calls (Menu, 2x8 Toolbox, Canvas, 2x14 Color Box + fg/bg swatch, Status Bar).
        pub fn render(&self, width: i32, height: i32) -> Vec<EditorDrawCall> {
            let mut calls = Vec::new();
            let menu_h = 19;
            let status_h = if self.show_status_bar { 22 } else { 0 };
            let colorbox_h = if self.show_colorbox { 46 } else { 0 };
            let toolbox_w = if self.show_toolbox { 56 } else { 0 };

            calls.push(EditorDrawCall::MenuBar {
                rect: Rect::new(0, 0, width, menu_h),
                top_labels: MAIN_MENU.iter().map(|m| m.label.to_string()).collect(),
            });

            if self.show_toolbox {
                let tb_h = (height - menu_h - colorbox_h - status_h).max(0);
                calls.push(EditorDrawCall::FillRect {
                    rect: Rect::new(0, menu_h, toolbox_w, tb_h),
                    color: Rgb::new(236, 233, 216),
                });
                for slot in &TOOLBOX_2X8 {
                    let bx = 4 + (slot.col as i32) * 24;
                    let by = menu_h + 4 + (slot.row as i32) * 24;
                    calls.push(EditorDrawCall::ToolButton {
                        rect: Rect::new(bx, by, 24, 24),
                        command_id: slot.id,
                        label: slot.name.to_string(),
                        pressed: self.active_tool == slot.id,
                        enabled: true,
                    });
                }
            }

            // Canvas workspace background (dark gray app workspace) + white image canvas.
            let ws_w = (width - toolbox_w).max(0);
            let ws_h = (height - menu_h - colorbox_h - status_h).max(0);
            calls.push(EditorDrawCall::FillRect {
                rect: Rect::new(toolbox_w, menu_h, ws_w, ws_h),
                color: Rgb::new(128, 128, 128),
            });
            calls.push(EditorDrawCall::FillRect {
                rect: Rect::new(
                    toolbox_w + 4,
                    menu_h + 4,
                    self.canvas_width as i32,
                    self.canvas_height as i32,
                ),
                color: self.bg_color,
            });
            if let Some(sel) = self.selection_rect {
                calls.push(EditorDrawCall::StrokeRect {
                    rect: Rect::new(toolbox_w + 4 + sel.x, menu_h + 4 + sel.y, sel.w, sel.h),
                    color: Rgb::new(0, 0, 128),
                });
            }

            if self.show_colorbox {
                let cb_y = height - status_h - colorbox_h;
                calls.push(EditorDrawCall::FillRect {
                    rect: Rect::new(0, cb_y, width, colorbox_h),
                    color: Rgb::new(236, 233, 216),
                });
                // Overlapping background & foreground swatch well (`IDBM_COMPWELL`).
                calls.push(EditorDrawCall::PaletteSwatch {
                    rect: Rect::new(14, cb_y + 16, 15, 15),
                    index: 254,
                    color: self.bg_color,
                    is_fg: false,
                    is_bg: true,
                });
                calls.push(EditorDrawCall::PaletteSwatch {
                    rect: Rect::new(7, cb_y + 9, 15, 15),
                    index: 255,
                    color: self.fg_color,
                    is_fg: true,
                    is_bg: false,
                });
                // Exact 2x14 28-color palette grid.
                for (i, &color) in self.palette.iter().enumerate() {
                    let row = (i / 14) as i32;
                    let col = (i % 14) as i32;
                    calls.push(EditorDrawCall::PaletteSwatch {
                        rect: Rect::new(36 + col * 16, cb_y + 6 + row * 16, 15, 15),
                        index: i as u8,
                        color,
                        is_fg: color == self.fg_color,
                        is_bg: color == self.bg_color,
                    });
                }
            }

            if self.show_status_bar {
                calls.push(EditorDrawCall::StatusBar {
                    rect: Rect::new(0, height - status_h, width, status_h),
                    panes: vec![
                        "For Help, click Help Topics on the Help Menu.".to_string(),
                        self.status_pos_text(),
                        self.status_size_text(),
                    ],
                });
            }

            calls
        }
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    // ---- 1. Notepad Tests ----

    #[test]
    fn notepad_menu_and_accelerators_match_nt51_rc() {
        let top: Vec<&str> = notepad::MAIN_MENU.iter().map(|m| m.label).collect();
        assert_eq!(top, vec!["&File", "&Edit", "F&ormat", "&View", "&Help"]);

        assert_eq!(
            find_menu_item(notepad::MAIN_MENU, notepad::cmd::M_NEW).unwrap().label,
            "&New"
        );
        assert_eq!(
            find_menu_item(notepad::MAIN_MENU, notepad::cmd::M_GOTO).unwrap().shortcut_text,
            "Ctrl+G"
        );
        assert_eq!(
            find_menu_item(notepad::MAIN_MENU, notepad::cmd::M_WW).unwrap().id,
            32
        );
        assert_eq!(
            find_menu_item(notepad::MAIN_MENU, notepad::cmd::M_STATUSBAR).unwrap().id,
            27
        );

        let accel_checks: &[(u16, bool, bool, bool, u16)] = &[
            (b'N' as u16, true, false, false, notepad::cmd::M_NEW),
            (b'O' as u16, true, false, false, notepad::cmd::M_OPEN),
            (b'S' as u16, true, false, false, notepad::cmd::M_SAVE),
            (b'P' as u16, true, false, false, notepad::cmd::M_PRINT),
            (b'Z' as u16, true, false, false, notepad::cmd::M_UNDO),
            (b'X' as u16, true, false, false, notepad::cmd::M_CUT),
            (b'C' as u16, true, false, false, notepad::cmd::M_COPY),
            (b'V' as u16, true, false, false, notepad::cmd::M_PASTE),
            (b'F' as u16, true, false, false, notepad::cmd::M_FIND),
            (b'H' as u16, true, false, false, notepad::cmd::M_REPLACE),
            (b'G' as u16, true, false, false, notepad::cmd::M_GOTO),
            (b'A' as u16, true, false, false, notepad::cmd::M_SELECTALL),
            (vk::VK_F3, false, false, false, notepad::cmd::M_FINDNEXT),
            (vk::VK_F5, false, false, false, notepad::cmd::M_DATETIME),
        ];
        for &(k, c, s, a, expected) in accel_checks {
            assert_eq!(lookup_accelerator(notepad::MAIN_ACCEL, k, c, s, a), Some(expected));
        }
    }

    #[test]
    fn notepad_word_wrap_disables_status_bar_and_goto_quirk() {
        let mut np = notepad::NotepadState::new();
        assert!(!np.word_wrap);
        assert!(!np.status_bar_visible);
        assert!(np.status_bar_menu_enabled);
        assert!(np.goto_menu_enabled);

        assert!(np.toggle_status_bar());
        assert!(np.status_bar_visible);

        // Turning Word Wrap ON hides status bar and disables both Status Bar and Go To.
        np.toggle_word_wrap();
        assert!(np.word_wrap);
        assert!(!np.status_bar_visible);
        assert!(!np.status_bar_menu_enabled);
        assert!(!np.goto_menu_enabled);
        assert!(!np.toggle_status_bar());
        assert_eq!(np.goto_line(1), notepad::GotoResult::DisabledByWordWrap);

        // Turning Word Wrap OFF restores saved status bar visibility and re-enables Go To.
        np.toggle_word_wrap();
        assert!(!np.word_wrap);
        assert!(np.status_bar_visible);
        assert!(np.status_bar_menu_enabled);
        assert!(np.goto_menu_enabled);
    }

    #[test]
    fn notepad_goto_status_bar_find_replace_and_page_setup() {
        let mut np = notepad::NotepadState::new();
        np.set_text("Alpha\nBeta alpha\nGamma");
        assert_eq!(np.line_count(), 3);
        assert_eq!(np.status_bar_line_col_text(), "   Ln 3, Col 6  ");

        assert_eq!(
            np.goto_line(2),
            notepad::GotoResult::Moved { line: 2, col: 1, offset: 6 }
        );
        assert_eq!(np.status_bar_line_col_text(), "   Ln 2, Col 1  ");
        assert_eq!(
            np.goto_line(99),
            notepad::GotoResult::OutOfRange {
                title: notepad::IDS_LINEERROR,
                message: notepad::IDS_LINETOOLARGE,
            }
        );

        // Find Next (case-insensitive Down, then Up)
        np.sel_start = 0;
        np.sel_end = 0;
        np.find_replace.find_what = "alpha".to_string();
        np.find_replace.match_case = false;
        np.find_replace.direction = notepad::SearchDirection::Down;
        assert_eq!(np.find_next(), Some((0, 5)));
        assert_eq!(np.find_next(), Some((11, 16)));
        np.find_replace.direction = notepad::SearchDirection::Up;
        assert_eq!(np.find_next(), Some((0, 5)));

        // Replace All (case-sensitive)
        np.find_replace.match_case = true;
        np.find_replace.replace_with = "OMEGA".to_string();
        assert_eq!(np.replace_all(), 1);
        assert_eq!(np.text, "Alpha\nBeta OMEGA\nGamma");

        // Page Setup margins and header/footer expansion
        let ps = notepad::PageSetup::default_us();
        assert_eq!((ps.margin_left, ps.margin_top), (750, 1000));
        assert_eq!(
            notepad::PageSetup::expand_template(&ps.header, "readme.txt", 3, "12:00", "2026-12-13"),
            "readme.txt"
        );
        assert_eq!(
            notepad::PageSetup::expand_template(&ps.footer, "readme.txt", 3, "12:00", "2026-12-13"),
            "Page 3"
        );
        assert_eq!(notepad::GOTO_DIALOG.width_dlu, 180);
        assert_eq!(notepad::PAGESETUP_DIALOG.width_dlu, 356);

        // Draw calls reflect scrollbar + status bar presence
        np.toggle_status_bar();
        let calls_unwrapped = np.render(640, 480);
        assert!(calls_unwrapped.iter().any(|c| matches!(c, EditorDrawCall::ScrollBar { horizontal: true, .. })));
        assert!(calls_unwrapped.iter().any(|c| matches!(c, EditorDrawCall::StatusBar { .. })));

        np.toggle_word_wrap();
        let calls_wrapped = np.render(640, 480);
        assert!(!calls_wrapped.iter().any(|c| matches!(c, EditorDrawCall::ScrollBar { horizontal: true, .. })));
        assert!(!calls_wrapped.iter().any(|c| matches!(c, EditorDrawCall::StatusBar { .. })));
    }

    // ---- 2. WordPad Tests ----

    #[test]
    fn wordpad_menus_accelerators_bars_ruler_and_richtext() {
        let top: Vec<&str> = wordpad::MAIN_MENU.iter().map(|m| m.label).collect();
        assert_eq!(top, vec!["&File", "&Edit", "&View", "&Insert", "F&ormat", "&Help"]);

        assert_eq!(
            lookup_accelerator(wordpad::MAIN_ACCEL, b'B' as u16, true, false, false),
            Some(wordpad::cmd::ID_CHAR_BOLD)
        );
        assert_eq!(
            lookup_accelerator(wordpad::MAIN_ACCEL, b'E' as u16, true, false, false),
            Some(wordpad::cmd::ID_PARA_CENTER)
        );
        assert_eq!(
            lookup_accelerator(wordpad::MAIN_ACCEL, vk::VK_F3, false, false, false),
            Some(wordpad::cmd::ID_EDIT_REPEAT)
        );
        assert_eq!(wordpad::FORMAT_BAR_FONT_SIZES.len(), 16);
        assert_eq!(wordpad::COLOR_MENU.len(), 17);
        assert_eq!(wordpad::DATE_DIALOG.id, wordpad::dlg::IDD_DATEDIALOG);

        let mut wp = wordpad::WordPadState::new();
        assert!(wp.dispatch_command(wordpad::cmd::ID_CHAR_BOLD));
        assert!(wp.dispatch_command(wordpad::cmd::ID_CHAR_ITALIC));
        assert!(wp.dispatch_command(wordpad::cmd::ID_PARA_CENTER));
        assert!(wp.dispatch_command(wordpad::cmd::ID_INSERT_BULLET));
        assert!(wp.dispatch_command(wordpad::cmd::ID_COLOR0 + 9)); // Red
        wp.append_text("Hello WordPad");

        let fmts = wordpad::available_date_time_formats(2026, 12, 13, 14, 5, 9);
        assert!(fmts.contains(&"December 13, 2026".to_string()));
        wp.insert_date_time(&fmts[3]);

        assert_eq!(wp.find_text("wordpad", false), Some((0, 6)));
        assert_eq!(wp.replace_all("WordPad", "NT5.1", true), 1);
        assert!(wp.paragraphs[0].plain_text().contains("Hello NT5.1"));

        // Ruler 0..6 inches & tab stops
        assert_eq!(wp.ruler.inches_max, 6);
        assert!(wp.ruler.set_tab_stop(1080));
        assert!(wp.ruler.tab_stops_twips.contains(&1080));
        assert!(wp.ruler.clear_tab_stop(1080));
        wp.ruler.clear_all_tabs();
        assert!(wp.ruler.tab_stops_twips.is_empty());

        let calls = wp.render(800, 600);
        let tick_labels: Vec<&str> = calls
            .iter()
            .filter_map(|c| match c {
                EditorDrawCall::RulerTick { label: Some(s), .. } => Some(s.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(tick_labels, vec!["1", "2", "3", "4", "5", "6"]);
        assert!(calls.iter().any(|c| matches!(
            c,
            EditorDrawCall::ToolButton { command_id, pressed: true, .. }
                if *command_id == wordpad::cmd::ID_CHAR_BOLD
        )));
    }

    // ---- 3. Paint Tests ----

    #[test]
    fn paint_menus_accelerators_toolbox_palette_and_transforms() {
        let top: Vec<&str> = mspaint::MAIN_MENU.iter().map(|m| m.label).collect();
        assert_eq!(top, vec!["&File", "&Edit", "&View", "&Image", "&Colors", "&Help"]);

        assert_eq!(
            lookup_accelerator(mspaint::MAIN_ACCEL, b'E' as u16, true, false, false),
            Some(mspaint::cmd::ID_IMAGE_ATTRIBUTES)
        );
        assert_eq!(
            lookup_accelerator(mspaint::MAIN_ACCEL, b'R' as u16, true, false, false),
            Some(mspaint::cmd::ID_IMAGE_FLIP_ROTATE)
        );
        assert_eq!(
            lookup_accelerator(mspaint::MAIN_ACCEL, b'W' as u16, true, false, false),
            Some(mspaint::cmd::ID_IMAGE_STRETCH_SKEW)
        );
        assert_eq!(
            lookup_accelerator(mspaint::MAIN_ACCEL, b'I' as u16, true, false, false),
            Some(mspaint::cmd::ID_IMAGE_INVERT_COLORS)
        );

        // Exact 2x8 16-tool toolbox & 2x14 28-color palette
        assert_eq!(mspaint::TOOLBOX_2X8.len(), 16);
        assert_eq!(mspaint::TOOLBOX_2X8[0].id, mspaint::cmd::IDMB_PICKRGNTOOL);
        assert_eq!(mspaint::TOOLBOX_2X8[15].id, mspaint::cmd::IDMB_RNDRECTTOOL);
        assert_eq!(mspaint::PALETTE_28.len(), 28);
        assert_eq!(mspaint::PALETTE_28[0], Rgb::new(0, 0, 0));
        assert_eq!(mspaint::PALETTE_28[14], Rgb::new(255, 255, 255));
        assert_eq!(mspaint::ATTRIBUTES_DIALOG.width_dlu, 234);
        assert_eq!(mspaint::FLIP_ROTATE_DIALOG.width_dlu, 200);
        assert_eq!(mspaint::STRETCH_SKEW_DIALOG.width_dlu, 232);

        let mut pt = mspaint::PaintState::new(4, 2);
        let red = Rgb::new(255, 0, 0);
        pt.set_pixel(0, 0, red);
        pt.apply_flip_rotate(mspaint::FlipRotateOp::FlipHorizontal);
        assert_eq!(pt.pixel(3, 0), Some(red));
        pt.apply_flip_rotate(mspaint::FlipRotateOp::Rotate90);
        assert_eq!((pt.canvas_width, pt.canvas_height), (2, 4));
        assert_eq!(pt.pixel(1, 3), Some(red));

        // Invert Colors (Ctrl+I)
        pt.dispatch_command(mspaint::cmd::ID_IMAGE_INVERT_COLORS);
        assert_eq!(pt.pixel(1, 3), Some(Rgb::new(0, 255, 255)));

        // Stretch 200% horizontal, 100% vertical
        assert!(pt.apply_stretch_skew(200, 100, 0, 0));
        assert_eq!((pt.canvas_width, pt.canvas_height), (4, 4));
        assert!(!pt.apply_stretch_skew(0, 100, 0, 0)); // invalid 0%

        // Attributes resize
        assert!(pt.apply_attributes(10, 8, mspaint::AttributeUnits::Pixels, false));
        assert_eq!((pt.canvas_width, pt.canvas_height), (10, 8));

        // Live status bar coordinates + selection size
        pt.cursor_pos = Some((12, 34));
        pt.selection_rect = Some(Rect::new(2, 3, 20, 15));
        assert_eq!(pt.status_pos_text(), "12,34");
        assert_eq!(pt.status_size_text(), "20x15");

        // Palette selection & draw calls
        assert!(pt.select_fg_palette(16)); // Bright Red
        assert!(pt.select_bg_palette(17)); // Yellow
        assert_eq!(pt.fg_color, Rgb::new(255, 0, 0));
        assert_eq!(pt.bg_color, Rgb::new(255, 255, 0));

        let calls = pt.render(640, 480);
        let tool_count = calls
            .iter()
            .filter(|c| matches!(c, EditorDrawCall::ToolButton { .. }))
            .count();
        let swatch_count = calls
            .iter()
            .filter(|c| matches!(c, EditorDrawCall::PaletteSwatch { .. }))
            .count();
        assert_eq!(tool_count, 16);
        assert_eq!(swatch_count, 30); // 28 palette entries + 2 fg/bg well swatches
        assert!(calls.iter().any(|c| matches!(
            c,
            EditorDrawCall::StatusBar { panes, .. } if panes[1] == "12,34" && panes[2] == "20x15"
        )));
    }
}
