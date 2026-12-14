//! 1:1 port of Windows NT 5.1 `notepad.exe` resource definitions (`notepad.h`, `notepad.rc`).

// PORT-REF: notepad.exe:notepad.h:M_CUT
pub const WM_CUT: u16 = 0x0300;
// PORT-REF: notepad.exe:notepad.h:M_COPY
pub const WM_COPY: u16 = 0x0301;
// PORT-REF: notepad.exe:notepad.h:M_PASTE
pub const WM_PASTE: u16 = 0x0302;
// PORT-REF: notepad.exe:notepad.h:M_CLEAR
pub const WM_CLEAR: u16 = 0x0303;

// PORT-REF: notepad.exe:notepad.h:ID_APPICON
pub const ID_APPICON: u16 = 1;
pub const ID_ICON: u16 = 2;
pub const ID_MENUBAR: u16 = 1;

// PORT-REF: notepad.exe:notepad.h:IDD_ABORTPRINT
pub const IDD_ABORTPRINT: u16 = 11;
pub const IDD_PAGESETUP: u16 = 12;
pub const IDD_SAVEDIALOG: u16 = 13;
pub const IDD_GOTODIALOG: u16 = 14;

// PORT-REF: notepad.exe:notepad.h:IDC_FILETYPE
pub const IDC_FILETYPE: u16 = 257;
pub const IDC_GOTO: u16 = 258;
pub const IDC_ENCODING: u16 = 259;

// PORT-REF: notepad.exe:notepad.h:ID_EDIT
pub const ID_EDIT: u16 = 15;
pub const ID_FILENAME: u16 = 20;
pub const ID_PAGENUMBER: u16 = 21;
pub const ID_HEADER: u16 = 30;
pub const ID_FOOTER: u16 = 31;
pub const ID_HEADER_LABEL: u16 = 32;
pub const ID_FOOTER_LABEL: u16 = 33;

// File menu command IDs.
// PORT-REF: notepad.exe:notepad.h:M_NEW
pub const M_NEW: u16 = 1;
pub const M_OPEN: u16 = 2;
pub const M_SAVE: u16 = 3;
pub const M_SAVEAS: u16 = 4;
pub const M_PAGESETUP: u16 = 5;
pub const M_PRINT: u16 = 6;
pub const M_EXIT: u16 = 7;

// Edit menu command IDs.
// PORT-REF: notepad.exe:notepad.h:M_UNDO
pub const M_UNDO: u16 = 16;
pub const M_CUT: u16 = WM_CUT;
pub const M_COPY: u16 = WM_COPY;
pub const M_PASTE: u16 = WM_PASTE;
pub const M_CLEAR: u16 = WM_CLEAR;
pub const M_FIND: u16 = 21;
pub const M_FINDNEXT: u16 = 22;
pub const M_REPLACE: u16 = 23;
pub const M_GOTO: u16 = 24;
pub const M_SELECTALL: u16 = 25;
pub const M_DATETIME: u16 = 26;
pub const M_STATUSBAR: u16 = 27;

// Format menu command IDs.
// PORT-REF: notepad.exe:notepad.h:M_WW
pub const M_WW: u16 = 32;
pub const M_SETFONT: u16 = 33;

// Help menu command IDs.
// PORT-REF: notepad.exe:notepad.h:M_HELP
pub const M_HELP: u16 = 64;
pub const M_ABOUT: u16 = 65;

// Buffer limits from notepad.h.
// PORT-REF: notepad.exe:notepad.h:CCHKEYMAX
pub const CCHKEYMAX: usize = 128;
pub const PT_LEN: usize = 40;
pub const BUFFER_TEST_SIZE: usize = 1024;

// String table IDs from notepad.h.
// PORT-REF: notepad.exe:notepad.h:IDS_DISKERROR
pub const IDS_DISKERROR: u16 = 1;
pub const IDS_FNF: u16 = 2;
pub const IDS_SCBC: u16 = 3;
pub const IDS_UNTITLED: u16 = 4;
pub const IDS_NOTEPAD: u16 = 5;
pub const IDS_CFS: u16 = 6;
pub const IDS_ERRSPACE: u16 = 7;
pub const IDS_FTL: u16 = 8;
pub const IDS_NN: u16 = 9;
pub const IDS_COMMDLGINIT: u16 = 10;
pub const IDS_PRINTDLGINIT: u16 = 11;
pub const IDS_CANTPRINT: u16 = 12;
pub const IDS_NVF: u16 = 13;
pub const IDS_CREATEERR: u16 = 14;
pub const IDS_NOWW: u16 = 15;
pub const IDS_MERGE1: u16 = 16;
pub const IDS_HELPFILE: u16 = 17;
pub const IDS_HEADER: u16 = 18;
pub const IDS_FOOTER: u16 = 19;
pub const IDS_ANSITEXT: u16 = 20;
pub const IDS_ALLFILES: u16 = 21;
pub const IDS_OPENCAPTION: u16 = 22;
pub const IDS_SAVECAPTION: u16 = 23;
pub const IDS_CANNOTQUIT: u16 = 24;
pub const IDS_LOADDRVFAIL: u16 = 25;
pub const IDS_ACCESSDENY: u16 = 26;
pub const IDS_ERRUNICODE: u16 = 27;
pub const IDS_FONTTOOBIG: u16 = 28;
pub const IDS_COMMDLGERR: u16 = 29;
pub const IDS_LINEERROR: u16 = 30;
pub const IDS_LINETOOLARGE: u16 = 31;
pub const IDS_FT_ANSI: u16 = 32;
pub const IDS_FT_UNICODE: u16 = 33;
pub const IDS_FT_UNICODEBE: u16 = 34;
pub const IDS_FT_UTF8: u16 = 35;
pub const IDS_CURRENT_PAGE: u16 = 36;
pub const IDS_LINECOL: u16 = 37;
pub const IDS_LETTERS: u16 = 45;

// PORT-REF: notepad.exe:notepad.rc:STRINGTABLE
pub fn load_string(id: u16) -> &'static str {
    match id {
        IDS_MERGE1 => "%%",
        IDS_DISKERROR => "Cannot open the %% file.\n\nMake sure a disk is in the drive you specified.",
        IDS_FNF => "Cannot find the %% file.\n\nDo you want to create a new file?",
        IDS_SCBC => "The text in the %% file has changed.\n\nDo you want to save the changes?",
        IDS_UNTITLED => "Untitled",
        IDS_NOTEPAD => " - Notepad",
        IDS_CFS => "Cannot find \"%%\"",
        IDS_ERRSPACE => "Not enough memory available to complete this operation. Quit one or more applications to increase available memory, and then try again.",
        IDS_FTL => "The %% file is too large for Notepad.\n\nUse another editor to edit the file.",
        IDS_NN => "Notepad",
        IDS_COMMDLGINIT => "Failed to Initialize File Dialogs. Change the Filename and try again.",
        IDS_PRINTDLGINIT => "Failed to Initialize Print Dialogs. Make sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly.",
        IDS_CANTPRINT => "Cannot print the %% file. Be sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly.",
        IDS_NVF => "Not a valid file name.",
        IDS_CREATEERR => "Cannot create the %% file.\n\nMake sure that the path and filename are correct.",
        IDS_NOWW => "Cannot carry out the Word Wrap command because there is too much text in the file.",
        IDS_HELPFILE => "notepad.hlp",
        IDS_HEADER => "&f",
        IDS_FOOTER => "Page &p",
        IDS_ANSITEXT => "Text Documents (*.txt)",
        IDS_ALLFILES => "All Files ",
        IDS_OPENCAPTION => "Open",
        IDS_SAVECAPTION => "Save As",
        IDS_CANNOTQUIT => "You cannot quit Windows because the Save As dialog\nbox in Notepad is open.  Switch to Notepad, close this\ndialog box, and then try quitting Windows again.",
        IDS_LOADDRVFAIL => "Cannot access your printer.\nBe sure that your printer is connected properly and use Control Panel to verify that the printer is configured properly.",
        IDS_ERRUNICODE => "%%\n This file contains characters in Unicode format which will be lost if you save this file as an ANSI encoded text file. To keep the Unicode information, click Cancel below and then select one of the Unicode options from the Encoding drop down list. Continue?",
        IDS_FONTTOOBIG => "Page too small to print one line.\nTry printing using smaller font.",
        IDS_COMMDLGERR => "Common Dialog error (0x%04x)",
        IDS_LINEERROR => "Notepad - Goto Line",
        IDS_LINETOOLARGE => "Line number out of range",
        IDS_FT_ANSI => "ANSI",
        IDS_FT_UNICODE => "Unicode",
        IDS_FT_UNICODEBE => "Unicode big endian",
        IDS_FT_UTF8 => "UTF-8",
        IDS_CURRENT_PAGE => "Page %d",
        IDS_LINECOL => "   Ln %d, Col %d  ",
        IDS_LETTERS => "fFpPtTdDcCrRlL",
        _ => "",
    }
}

/// Menu item entry inside a Notepad popup menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuEntry {
    Item {
        id: u16,
        text: &'static str,
        initially_grayed: bool,
    },
    Separator,
}

/// Top-level popup menu in `ID_MENUBAR`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MenuPopup {
    pub title: &'static str,
    pub items: &'static [MenuEntry],
}

// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
pub const FILE_MENU_ITEMS: &[MenuEntry] = &[
    MenuEntry::Item { id: M_NEW, text: "&New\tCtrl+N", initially_grayed: false },
    MenuEntry::Item { id: M_OPEN, text: "&Open...\tCtrl+O", initially_grayed: false },
    MenuEntry::Item { id: M_SAVE, text: "&Save\tCtrl+S", initially_grayed: false },
    MenuEntry::Item { id: M_SAVEAS, text: "Save &As...", initially_grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { id: M_PAGESETUP, text: "Page Set&up...", initially_grayed: false },
    MenuEntry::Item { id: M_PRINT, text: "&Print...\tCtrl+P", initially_grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { id: M_EXIT, text: "E&xit", initially_grayed: false },
];

// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
pub const EDIT_MENU_ITEMS: &[MenuEntry] = &[
    MenuEntry::Item { id: M_UNDO, text: "&Undo\tCtrl+Z", initially_grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { id: M_CUT, text: "Cu&t\tCtrl+X", initially_grayed: true },
    MenuEntry::Item { id: M_COPY, text: "&Copy\tCtrl+C", initially_grayed: true },
    MenuEntry::Item { id: M_PASTE, text: "&Paste\tCtrl+V", initially_grayed: true },
    MenuEntry::Item { id: M_CLEAR, text: "De&lete\tDel", initially_grayed: true },
    MenuEntry::Separator,
    MenuEntry::Item { id: M_FIND, text: "&Find...\tCtrl+F", initially_grayed: false },
    MenuEntry::Item { id: M_FINDNEXT, text: "Find &Next\tF3", initially_grayed: false },
    MenuEntry::Item { id: M_REPLACE, text: "&Replace...\tCtrl+H", initially_grayed: false },
    MenuEntry::Item { id: M_GOTO, text: "&Go To...\tCtrl+G", initially_grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { id: M_SELECTALL, text: "Select &All\tCtrl+A", initially_grayed: false },
    MenuEntry::Item { id: M_DATETIME, text: "Time/&Date\tF5", initially_grayed: false },
];

// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
pub const FORMAT_MENU_ITEMS: &[MenuEntry] = &[
    MenuEntry::Item { id: M_WW, text: "&Word Wrap", initially_grayed: false },
    MenuEntry::Item { id: M_SETFONT, text: "&Font...", initially_grayed: false },
];

// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
pub const VIEW_MENU_ITEMS: &[MenuEntry] = &[
    MenuEntry::Item { id: M_STATUSBAR, text: "&Status Bar", initially_grayed: false },
];

// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
pub const HELP_MENU_ITEMS: &[MenuEntry] = &[
    MenuEntry::Item { id: M_HELP, text: "&Help Topics", initially_grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { id: M_ABOUT, text: "&About Notepad", initially_grayed: false },
];

/// Exact 5-menu structure from `notepad.rc` (`File`, `Edit`, `Format`, `View`, `Help`).
// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
pub const ID_MENUBAR_POPUPS: &[MenuPopup] = &[
    MenuPopup { title: "&File", items: FILE_MENU_ITEMS },
    MenuPopup { title: "&Edit", items: EDIT_MENU_ITEMS },
    MenuPopup { title: "F&ormat", items: FORMAT_MENU_ITEMS },
    MenuPopup { title: "&View", items: VIEW_MENU_ITEMS },
    MenuPopup { title: "&Help", items: HELP_MENU_ITEMS },
];

// Virtual key codes used by Notepad's accelerator table and keyboard handler.
pub const VK_BACK: u16 = 0x08;
pub const VK_TAB: u16 = 0x09;
pub const VK_RETURN: u16 = 0x0D;
pub const VK_ESCAPE: u16 = 0x1B;
pub const VK_END: u16 = 0x23;
pub const VK_HOME: u16 = 0x24;
pub const VK_LEFT: u16 = 0x25;
pub const VK_UP: u16 = 0x26;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DOWN: u16 = 0x28;
pub const VK_INSERT: u16 = 0x2D;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F3: u16 = 0x72;
pub const VK_F5: u16 = 0x74;

/// Modifier mask for accelerator entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccelFlags {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
}

impl AccelFlags {
    pub const NONE: Self = Self { ctrl: false, alt: false, shift: false };
    pub const CTRL: Self = Self { ctrl: true, alt: false, shift: false };
    pub const ALT: Self = Self { ctrl: false, alt: true, shift: false };
}

/// Entry in the `MainAcc` accelerator table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Accelerator {
    pub vk: u16,
    pub flags: AccelFlags,
    pub cmd: u16,
}

// PORT-REF: notepad.exe:notepad.rc:MainAcc
pub const MAIN_ACCEL: &[Accelerator] = &[
    Accelerator { vk: b'N' as u16, flags: AccelFlags::CTRL, cmd: M_NEW },
    Accelerator { vk: b'O' as u16, flags: AccelFlags::CTRL, cmd: M_OPEN },
    Accelerator { vk: b'S' as u16, flags: AccelFlags::CTRL, cmd: M_SAVE },
    Accelerator { vk: b'P' as u16, flags: AccelFlags::CTRL, cmd: M_PRINT },
    Accelerator { vk: VK_INSERT, flags: AccelFlags::CTRL, cmd: M_COPY },
    Accelerator { vk: VK_F1, flags: AccelFlags::NONE, cmd: M_HELP },
    Accelerator { vk: VK_F3, flags: AccelFlags::NONE, cmd: M_FINDNEXT },
    Accelerator { vk: VK_F5, flags: AccelFlags::NONE, cmd: M_DATETIME },
    Accelerator { vk: b'G' as u16, flags: AccelFlags::CTRL, cmd: M_GOTO },
    Accelerator { vk: b'F' as u16, flags: AccelFlags::CTRL, cmd: M_FIND },
    Accelerator { vk: b'H' as u16, flags: AccelFlags::CTRL, cmd: M_REPLACE },
    Accelerator { vk: VK_BACK, flags: AccelFlags::ALT, cmd: M_UNDO },
    Accelerator { vk: b'Z' as u16, flags: AccelFlags::CTRL, cmd: M_UNDO },
    Accelerator { vk: b'X' as u16, flags: AccelFlags::CTRL, cmd: M_CUT },
    Accelerator { vk: b'C' as u16, flags: AccelFlags::CTRL, cmd: M_COPY },
    Accelerator { vk: b'V' as u16, flags: AccelFlags::CTRL, cmd: M_PASTE },
    Accelerator { vk: b'A' as u16, flags: AccelFlags::CTRL, cmd: M_SELECTALL },
    Accelerator { vk: VK_DELETE, flags: AccelFlags::NONE, cmd: M_CLEAR },
];

/// Translates a virtual key + modifier state using `MAIN_ACCEL`.
// PORT-REF: notepad.exe:notepad.c:WinMain
pub fn translate_accelerator(vk: u16, ctrl: bool, alt: bool, shift: bool) -> Option<u16> {
    for acc in MAIN_ACCEL {
        if acc.vk == vk
            && acc.flags.ctrl == ctrl
            && acc.flags.alt == alt
            && acc.flags.shift == shift
        {
            return Some(acc.cmd);
        }
    }
    // Accept lowercase ASCII letter codes with Ctrl (e.g. 'c' -> 'C') without
    // colliding with Win32 VK_F1..VK_F12 (0x70..=0x7B).
    if ctrl && (b'a' as u16..=b'z' as u16).contains(&vk) {
        let upper = vk - 32;
        for acc in MAIN_ACCEL {
            if acc.vk == upper
                && acc.flags.ctrl == ctrl
                && acc.flags.alt == alt
                && acc.flags.shift == shift
            {
                return Some(acc.cmd);
            }
        }
    }
    None
}
