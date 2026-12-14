#![forbid(unsafe_code)]

//! Isolated 1:1 Rust port of NT 5.1 `comctl32.dll` v6 treeview and bar controls:
//! - [`treeview`]: `SysTreeView32` (`treeview.c`, `tvmem.c`, `tvpaint.c`)
//! - [`toolbar`]: `ToolbarWindow32` (`toolbar.cpp`)
//! - [`tab`]: `SysTabControl32` (`tab.c`)
//! - [`status`]: `msctls_statusbar32` (`status.c`)

extern crate alloc;

use alloc::string::String;

pub mod status;
pub mod tab;
pub mod toolbar;
pub mod treeview;

/// Standard 96 DPI system edge metric (`SM_CXEDGE` / `g_cxEdge`).
pub const G_CX_EDGE: i32 = 2;
/// Standard 96 DPI system edge metric (`SM_CYEDGE` / `g_cyEdge`).
pub const G_CY_EDGE: i32 = 2;
/// Standard 96 DPI system border metric (`SM_CXBORDER` / `g_cxBorder`).
pub const G_CX_BORDER: i32 = 1;
/// Standard 96 DPI system border metric (`SM_CYBORDER` / `g_cyBorder`).
pub const G_CY_BORDER: i32 = 1;
/// Standard 96 DPI vertical scrollbar width (`SM_CXVSCROLL` / `g_cxVScroll`).
pub const G_CX_VSCROLL: i32 = 16;

/// Win32 virtual key codes used by common control keyboard navigation.
pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_SPACE: u32 = 0x20;
pub const VK_PRIOR: u32 = 0x21;
pub const VK_NEXT: u32 = 0x22;
pub const VK_END: u32 = 0x23;
pub const VK_HOME: u32 = 0x24;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_MULTIPLY: u32 = 0x6A;
pub const VK_ADD: u32 = 0x6B;
pub const VK_SUBTRACT: u32 = 0x6D;

/// `WM_KEYDOWN` message ID.
pub const WM_KEYDOWN: u32 = 0x0100;
/// `WM_USER` base message ID.
pub const WM_USER: u32 = 0x0400;

/// Win32 `POINT` equivalent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Win32 `RECT` equivalent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn contains(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }

    pub fn inflate(&mut self, dx: i32, dy: i32) {
        self.left -= dx;
        self.right += dx;
        self.top -= dy;
        self.bottom += dy;
    }

    pub fn offset(&mut self, dx: i32, dy: i32) {
        self.left += dx;
        self.right += dx;
        self.top += dy;
        self.bottom += dy;
    }
}

/// Visual style era controlling how common controls render chrome and glyphs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisualStyleEra {
    /// Windows 95/98/2000 Classic (unthemed GDI, dotted tree lines, `[+]`/`[-]` boxes).
    Classic,
    /// Windows XP Luna (uxtheme with dotted tree lines and XP glyph boxes).
    LunaXp,
    /// Windows Vista/7 Aero (Explorer tree chevrons, glass/themed toolbars and tabs).
    AeroWin7,
    /// Windows 10/11 Fluent (chevron glyphs, flat highlight bars and tabs).
    FluentWin10_11,
}

impl VisualStyleEra {
    /// Returns true for Windows 7-11 eras that render disclosure chevrons instead
    /// of Classic/XP dotted tree lines and `[+]`/`[-]` boxes.
    pub const fn uses_chevrons(self) -> bool {
        matches!(self, Self::AeroWin7 | Self::FluentWin10_11)
    }

    /// Returns true when uxtheme visual styles are active.
    pub const fn is_themed(self) -> bool {
        !matches!(self, Self::Classic)
    }
}

/// Recorded GDI / UxTheme draw call emitted by the ported `comctl32` controls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComctlDrawCall {
    FillRect {
        rc: Rect,
        color: u32,
    },
    DottedLine {
        x: i32,
        y: i32,
        length: i32,
        vertical: bool,
        color: u32,
    },
    TreePlusMinusBox {
        center_x: i32,
        center_y: i32,
        half_size: i32,
        is_plus: bool,
        themed: bool,
    },
    TreeChevron {
        rc: Rect,
        expanded: bool,
        hot: bool,
    },
    DrawEdge {
        rc: Rect,
        edge: u32,
        flags: u32,
    },
    DrawThemeBackground {
        class: &'static str,
        part_id: i32,
        state_id: i32,
        rc: Rect,
    },
    DrawIcon {
        rc: Rect,
        image_index: i32,
        disabled: bool,
    },
    DrawText {
        rc: Rect,
        text: String,
        color: u32,
        bold: bool,
        flags: u32,
    },
    DrawDropDownArrow {
        rc: Rect,
        disabled: bool,
    },
    DrawSizeGrip {
        rc: Rect,
        themed: bool,
    },
}

pub use status::{StatusBar32, StatusPart};
pub use tab::{SysTabControl32, TabItem, TcHitTestInfo, TcItem};
pub use toolbar::{TbButton, TbButtonData, ToolbarWindow32};
pub use treeview::{HTreeItem, SysTreeView32, TreeItemNode, TvHitTestInfo, TvInsertStruct, TvItem};
