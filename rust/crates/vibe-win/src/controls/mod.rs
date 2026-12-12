//! Comctl32 Common Controls, Comdlg32 Common Dialogs, Property Sheets, and MSVCRT stdio/codepages.
//!
//! Zero-dependency Rust implementation compiling cleanly for both native targets and
//! `wasm32-unknown-unknown`.

pub mod comctl;
pub mod comdlg;
pub mod msvcrt;

pub use comctl::{
    CommonControls, ImageEntry, ImageList, ImageListManager, ListView, ListViewColumn,
    ListViewItem, ListViewMode, ProgressBar, PropSheetAction, PropSheetButton, PropSheetEvent,
    PropSheetHeader, PropSheetPage, PropSheetPageState, PropSheetResult, PropertySheet, StatusBar,
    StatusBarPart, TabControl, TabItem, Toolbar, ToolbarButton, TrackBar, TreeInsertPosition,
    TreeView, TreeViewNode,
};
pub use comdlg::{
    ChooseColorState, ChooseFontState, CommDlgError, CommonDialogs, FileDialogKind,
    FileDialogState, FileFilter, FindReplaceResult, FindReplaceState, LogFont, OpenFileNameRequest,
    OpenFileNameResult, match_wildcard, matches_filter, parse_filter_string,
};
pub use msvcrt::{
    CP_ACP, CP_OEMCP, CP_UTF8, CP437_HIGH, CP1252_HIGH, FileHandle, MsvcrtRuntime, PrintfArg,
    SeekOrigin, StdioError, format_printf, multi_byte_to_wide_char, snprintf,
    utf8_to_utf16, utf8_to_utf16le_bytes, utf16_to_utf8, utf16le_bytes_to_utf8,
    wide_char_to_multi_byte,
};

/// Win32 window handle.
pub type Hwnd = u32;

/// Win32 image list handle (`HIMAGELIST`).
pub type HImageList = u32;

/// Win32 tree view item handle (`HTREEITEM`).
pub type HTreeItem = u32;

/// Win32 property sheet page handle (`HPROPSHEETPAGE`).
pub type HPropSheetPage = u32;

/// Win32 `COLORREF` packed as `0x00BBGGRR`.
pub type ColorRef = u32;

/// Packs 8-bit red, green, and blue channels into a Win32 `COLORREF` (`0x00BBGGRR`).
#[inline]
pub const fn rgb(r: u8, g: u8, b: u8) -> ColorRef {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

/// Extracts the red channel from a Win32 `COLORREF`.
#[inline]
pub const fn get_r(color: ColorRef) -> u8 {
    (color & 0xFF) as u8
}

/// Extracts the green channel from a Win32 `COLORREF`.
#[inline]
pub const fn get_g(color: ColorRef) -> u8 {
    ((color >> 8) & 0xFF) as u8
}

/// Extracts the blue channel from a Win32 `COLORREF`.
#[inline]
pub const fn get_b(color: ColorRef) -> u8 {
    ((color >> 16) & 0xFF) as u8
}

/// Win32 `RECT` geometry for controls and hit-testing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ControlRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl ControlRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    #[inline]
    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    #[inline]
    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    #[inline]
    pub const fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

/// Generic `WM_NOTIFY` payload emitted by common controls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlNotification {
    pub hwnd_from: Hwnd,
    pub id_from: u32,
    pub code: i32,
    pub item_index: i32,
    pub subitem_index: i32,
    pub tree_item: HTreeItem,
    pub lparam: isize,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colorref_roundtrip() {
        let c = rgb(0x12, 0x34, 0x56);
        assert_eq!(c, 0x0056_3412);
        assert_eq!(get_r(c), 0x12);
        assert_eq!(get_g(c), 0x34);
        assert_eq!(get_b(c), 0x56);
    }

    #[test]
    fn control_rect_geometry() {
        let r = ControlRect::new(10, 20, 110, 70);
        assert_eq!(r.width(), 100);
        assert_eq!(r.height(), 50);
        assert!(r.contains(10, 20));
        assert!(r.contains(109, 69));
        assert!(!r.contains(110, 69));
        assert!(!r.contains(9, 20));
    }
}
