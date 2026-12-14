#![forbid(unsafe_code)]

//! Wave 312: Ground-up NT 5.1 File Explorer, Internet Explorer, Control Panel,
//! `winver.exe` About Windows dialog, `Folder Options` property sheet, and
//! 500ms `TTDT_INITIAL` Tooltip Delay Controller.
//!
//! Shared across both desktop `vibe-box` and web `vibe-wasm` (`core` + `alloc`
//! only, `#![forbid(unsafe_code)]`). References NT 5.1 shell32
//! (`defview.cpp`, `about.c`, `fldrprop.cpp`), `comctl32` (`tooltips.c`), and
//! `inetcore/shdocvw`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

// ============================================================================
// Shared Edition & Geometry Types
// ============================================================================

/// Windows edition selector shared by `winver.exe`, `Folder Options`,
/// Control Panel, and shell chrome.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WinEdition {
    Win95,
    Win98,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl WinEdition {
    /// All supported editions in chronological order.
    pub const ALL: [WinEdition; 8] = [
        WinEdition::Win95,
        WinEdition::Win98,
        WinEdition::Win2000,
        WinEdition::WinXp,
        WinEdition::Win7,
        WinEdition::Win81,
        WinEdition::Win10,
        WinEdition::Win11,
    ];

    /// Exact `winver.exe` edition wordmark.
    pub fn wordmark(self) -> &'static str {
        match self {
            WinEdition::Win95 => "Windows 95",
            WinEdition::Win98 => "Windows 98",
            WinEdition::Win2000 => "Windows 2000 Professional",
            WinEdition::WinXp => "Microsoft Windows XP Professional",
            WinEdition::Win7 => "Windows 7 Ultimate",
            WinEdition::Win81 => "Windows 8.1 Pro",
            WinEdition::Win10 => "Windows 10 Pro",
            WinEdition::Win11 => "Windows 11 Pro",
        }
    }

    /// Exact `winver.exe` version and build string.
    pub fn version_build_string(self) -> &'static str {
        match self {
            WinEdition::Win95 => "Version 4.00.950",
            WinEdition::Win98 => "Version 4.10.2222 A",
            WinEdition::Win2000 => "Version 5.0 (Build 2195: Service Pack 4)",
            WinEdition::WinXp => "Version 5.1 (Build 2600.xpsp_sp3_gdr)",
            WinEdition::Win7 => "Version 6.1 (Build 7601: Service Pack 1)",
            WinEdition::Win81 => "Version 6.3 (Build 9600)",
            WinEdition::Win10 => "Version 10.0 (OS Build 19045)",
            WinEdition::Win11 => "Version 23H2 (OS Build 22631)",
        }
    }

    /// Exact copyright line for the edition.
    pub fn copyright_string(self) -> &'static str {
        match self {
            WinEdition::Win95 => "Copyright (C) 1981-1995 Microsoft Corp.",
            WinEdition::Win98 => "Copyright (C) 1981-1999 Microsoft Corp.",
            WinEdition::Win2000 => "Copyright (C) 1981-2000 Microsoft Corp.",
            WinEdition::WinXp => "Copyright (C) 1985-2001 Microsoft Corporation",
            WinEdition::Win7 => "Copyright (C) 2009 Microsoft Corporation. All rights reserved.",
            WinEdition::Win81 => "Copyright (C) 2013 Microsoft Corporation. All rights reserved.",
            WinEdition::Win10 => "Copyright (C) Microsoft Corporation. All rights reserved.",
            WinEdition::Win11 => "Copyright (C) Microsoft Corporation. All rights reserved.",
        }
    }

    /// True for Win95/Win98/Win2000 classic 3D visual style.
    pub fn is_classic(self) -> bool {
        matches!(self, WinEdition::Win95 | WinEdition::Win98 | WinEdition::Win2000)
    }

    /// True for Windows 7 Aero visual style.
    pub fn is_aero(self) -> bool {
        matches!(self, WinEdition::Win7)
    }

    /// True for Win8.1/Win10/Win11 flat/modern visual style.
    pub fn is_modern(self) -> bool {
        matches!(self, WinEdition::Win81 | WinEdition::Win10 | WinEdition::Win11)
    }

    /// Label of the third tab in `Folder Options` ("File Types" on classic/XP, "Search" on Win7+).
    pub fn folder_options_third_tab_label(self) -> &'static str {
        match self {
            WinEdition::Win95 | WinEdition::Win98 | WinEdition::Win2000 | WinEdition::WinXp => {
                "File Types"
            }
            WinEdition::Win7 | WinEdition::Win81 | WinEdition::Win10 | WinEdition::Win11 => {
                "Search"
            }
        }
    }
}

/// Axis-aligned rectangle in logical dialog pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl UiRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }
}

// ============================================================================
// 1. 500ms TTDT_INITIAL Tooltip Delay Controller (comctl32 tooltips.c)
// ============================================================================

/// Default initial hover delay in milliseconds (`TTDT_INITIAL` in `comctl32`).
pub const TTDT_INITIAL_MS: f64 = 500.0;
/// Reshow delay when moving directly from an active tooltip (`TTDT_RESHOW`).
pub const TTDT_RESHOW_MS: f64 = 100.0;
/// Autopop hide delay in milliseconds (`TTDT_AUTOPOP`).
pub const TTDT_AUTOPOP_MS: f64 = 5000.0;

/// Shell element category that requested a tooltip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TooltipTargetKind {
    StartButton,
    TaskbarButton,
    CaptionButton,
    TrayIcon,
    ToolbarButton,
    Custom,
}

/// Active tooltip payload returned once the delay timer expires.
#[derive(Debug, Clone, PartialEq)]
pub struct VisibleTooltip {
    pub target_id: String,
    pub kind: TooltipTargetKind,
    pub text: String,
    pub anchor_x: i32,
    pub anchor_y: i32,
    pub shown_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
struct PendingHover {
    target_id: String,
    kind: TooltipTargetKind,
    text: String,
    anchor_x: i32,
    anchor_y: i32,
    elapsed_ms: f64,
    required_delay_ms: f64,
    visible: bool,
    shown_ms: f64,
    autopopped: bool,
}

/// Exact `comctl32` `tooltips.c` delay state machine.
///
/// Hovering any target starts a 500ms `TTDT_INITIAL` timer; `visible_tooltip()`
/// returns `None` until `elapsed_ms >= 500.0`. Moving off cancels immediately,
/// and an active tooltip auto-hides after 5000ms (`TTDT_AUTOPOP`).
#[derive(Debug, Clone, Default)]
pub struct TooltipDelayController {
    hover: Option<PendingHover>,
    reshow_grace_ms: f64,
}

impl TooltipDelayController {
    pub fn new() -> Self {
        Self {
            hover: None,
            reshow_grace_ms: 0.0,
        }
    }

    /// Notify controller that the cursor is hovering a tooltip target.
    pub fn on_hover(
        &mut self,
        target_id: &str,
        kind: TooltipTargetKind,
        text: &str,
        anchor_x: i32,
        anchor_y: i32,
    ) {
        if let Some(current) = &mut self.hover {
            if current.target_id == target_id && current.kind == kind {
                current.text = text.to_string();
                current.anchor_x = anchor_x;
                current.anchor_y = anchor_y;
                return;
            }
            let was_visible = current.visible;
            let required_delay_ms = if was_visible {
                TTDT_RESHOW_MS
            } else {
                TTDT_INITIAL_MS
            };
            self.hover = Some(PendingHover {
                target_id: target_id.to_string(),
                kind,
                text: text.to_string(),
                anchor_x,
                anchor_y,
                elapsed_ms: 0.0,
                required_delay_ms,
                visible: false,
                shown_ms: 0.0,
                autopopped: false,
            });
            return;
        }

        let required_delay_ms = if self.reshow_grace_ms > 0.0 {
            TTDT_RESHOW_MS
        } else {
            TTDT_INITIAL_MS
        };
        self.hover = Some(PendingHover {
            target_id: target_id.to_string(),
            kind,
            text: text.to_string(),
            anchor_x,
            anchor_y,
            elapsed_ms: 0.0,
            required_delay_ms,
            visible: false,
            shown_ms: 0.0,
            autopopped: false,
        });
    }

    /// Notify controller that the cursor left all tooltip targets.
    /// Cancels any pending or visible tooltip immediately.
    pub fn on_leave(&mut self) {
        self.hover = None;
        self.reshow_grace_ms = 0.0;
    }

    /// Notify controller of a mouse button press (`TTM_POP` behavior).
    pub fn on_click(&mut self) {
        self.hover = None;
        self.reshow_grace_ms = 0.0;
    }

    /// Advance the tooltip state machine by `dt_ms` milliseconds.
    pub fn tick(&mut self, dt_ms: f64) {
        if dt_ms <= 0.0 || !dt_ms.is_finite() {
            return;
        }
        if self.reshow_grace_ms > 0.0 {
            self.reshow_grace_ms = (self.reshow_grace_ms - dt_ms).max(0.0);
        }
        let Some(h) = &mut self.hover else {
            return;
        };
        if h.autopopped {
            return;
        }
        h.elapsed_ms += dt_ms;
        if !h.visible {
            if h.elapsed_ms >= h.required_delay_ms {
                h.visible = true;
                h.shown_ms = h.elapsed_ms - h.required_delay_ms;
                if h.shown_ms >= TTDT_AUTOPOP_MS {
                    h.visible = false;
                    h.autopopped = true;
                }
            }
        } else {
            h.shown_ms += dt_ms;
            if h.shown_ms >= TTDT_AUTOPOP_MS {
                h.visible = false;
                h.autopopped = true;
            }
        }
    }

    /// Returns the currently visible tooltip, or `None` if hidden or waiting on delay.
    pub fn visible_tooltip(&self) -> Option<VisibleTooltip> {
        let h = self.hover.as_ref()?;
        if !h.visible {
            return None;
        }
        Some(VisibleTooltip {
            target_id: h.target_id.clone(),
            kind: h.kind,
            text: h.text.clone(),
            anchor_x: h.anchor_x,
            anchor_y: h.anchor_y,
            shown_ms: h.shown_ms,
        })
    }

    /// True if a tooltip is currently visible.
    pub fn is_visible(&self) -> bool {
        self.hover.as_ref().is_some_and(|h| h.visible)
    }

    /// Elapsed hover time on the current target in milliseconds.
    pub fn elapsed_ms(&self) -> f64 {
        self.hover.as_ref().map_or(0.0, |h| h.elapsed_ms)
    }
}

// ============================================================================
// 2. Ground-Up NT 5.1 File Explorer (defview.cpp)
// ============================================================================

/// Kind of entry in the hierarchical File Explorer virtual filesystem.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VfsEntryKind {
    Drive,
    SpecialFolder,
    Folder,
    File,
}

/// Node in the hierarchical directory tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfsNode {
    pub name: String,
    pub kind: VfsEntryKind,
    pub date_modified: String,
    pub hidden: bool,
    pub content: String,
    pub children: Vec<VfsNode>,
}

impl VfsNode {
    fn folder(name: &str, date_modified: &str, children: Vec<VfsNode>) -> Self {
        Self {
            name: name.to_string(),
            kind: VfsEntryKind::Folder,
            date_modified: date_modified.to_string(),
            hidden: false,
            content: String::new(),
            children,
        }
    }

    fn drive(name: &str, children: Vec<VfsNode>) -> Self {
        Self {
            name: name.to_string(),
            kind: VfsEntryKind::Drive,
            date_modified: "2026-12-13 09:00".to_string(),
            hidden: false,
            content: String::new(),
            children,
        }
    }

    fn special(name: &str, children: Vec<VfsNode>) -> Self {
        Self {
            name: name.to_string(),
            kind: VfsEntryKind::SpecialFolder,
            date_modified: "2026-12-13 09:00".to_string(),
            hidden: false,
            content: String::new(),
            children,
        }
    }

    fn file(name: &str, date_modified: &str, content: &str) -> Self {
        Self {
            name: name.to_string(),
            kind: VfsEntryKind::File,
            date_modified: date_modified.to_string(),
            hidden: false,
            content: content.to_string(),
            children: Vec::new(),
        }
    }

    pub fn is_container(&self) -> bool {
        !matches!(self.kind, VfsEntryKind::File)
    }

    pub fn size_bytes(&self) -> usize {
        if self.is_container() {
            0
        } else {
            self.content.len()
        }
    }

    pub fn item_type(&self) -> &'static str {
        match self.kind {
            VfsEntryKind::Drive => "Local Disk",
            VfsEntryKind::SpecialFolder => "System Folder",
            VfsEntryKind::Folder => "File Folder",
            VfsEntryKind::File => {
                let lower = self.name.to_ascii_lowercase();
                if lower.ends_with(".txt") {
                    "Text Document"
                } else if lower.ends_with(".ini") || lower.ends_with(".inf") {
                    "Configuration Settings"
                } else if lower.ends_with(".log") {
                    "Log File"
                } else if lower.ends_with(".bat") {
                    "MS-DOS Batch File"
                } else if lower.ends_with(".exe") {
                    "Application"
                } else if lower.ends_with(".bmp") || lower.ends_with(".png") {
                    "Bitmap Image"
                } else if lower.ends_with(".wav") || lower.ends_with(".mp3") {
                    "Wave Sound"
                } else if lower.ends_with(".avi") || lower.ends_with(".mp4") {
                    "Video Clip"
                } else {
                    "File"
                }
            }
        }
    }
}

/// View mode supported by `Nt51FileExplorer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerViewMode {
    Details,
    LargeIcons,
    Tiles,
    List,
}

/// Sort column in `Details` view (`Name | Date modified | Type | Size`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerSortColumn {
    Name,
    DateModified,
    ItemType,
    Size,
}

/// Sort direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerSortOrder {
    Ascending,
    Descending,
}

/// Clipboard operation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerClipboardMode {
    Copy,
    Cut,
}

/// Rendered list item for the current directory view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerListItem {
    pub name: String,
    pub display_name: String,
    pub full_path: String,
    pub kind: VfsEntryKind,
    pub date_modified: String,
    pub item_type: String,
    pub size_bytes: usize,
    pub selected: bool,
}

/// Action returned when double-clicking an item in File Explorer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExplorerOpenAction {
    EnteredFolder(String),
    OpenInNotepad(String, String),
    LaunchExe(String),
    OpenControlPanel,
    NoOp,
}

/// Ground-up NT 5.1 File Explorer backed by a hierarchical directory tree.
#[derive(Debug, Clone)]
pub struct Nt51FileExplorer {
    roots: Vec<VfsNode>,
    pub current_path: String,
    pub address_bar_input: String,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub selected_names: Vec<String>,
    pub view_mode: ExplorerViewMode,
    pub sort_column: ExplorerSortColumn,
    pub sort_order: ExplorerSortOrder,
    pub search_query: String,
    pub show_hidden_files: bool,
    pub hide_known_extensions: bool,
    clipboard: Option<(ExplorerClipboardMode, Vec<VfsNode>)>,
}

impl Default for Nt51FileExplorer {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51FileExplorer {
    /// Construct a File Explorer with the authentic default Windows tree.
    pub fn new() -> Self {
        let mut desktop_ini = VfsNode::file(
            "desktop.ini",
            "2026-12-13 08:00",
            "[.ShellClassInfo]\r\nLocalizedResourceName=@shell32.dll,-21769\r\n",
        );
        desktop_ini.hidden = true;

        let c_drive = VfsNode::drive(
            "C:",
            vec![
                VfsNode::folder(
                    "Windows",
                    "2026-12-13 08:15",
                    vec![
                        VfsNode::folder(
                            "System32",
                            "2026-12-13 08:15",
                            vec![
                                VfsNode::file("cmd.exe", "2026-12-13 08:15", "MZ_CMD_BINARY"),
                                VfsNode::file(
                                    "notepad.exe",
                                    "2026-12-13 08:15",
                                    "MZ_NOTEPAD_BINARY",
                                ),
                                VfsNode::file("calc.exe", "2026-12-13 08:15", "MZ_CALC_BINARY"),
                                VfsNode::file(
                                    "winver.exe",
                                    "2026-12-13 08:15",
                                    "MZ_WINVER_BINARY",
                                ),
                                VfsNode::file(
                                    "taskmgr.exe",
                                    "2026-12-13 08:15",
                                    "MZ_TASKMGR_BINARY",
                                ),
                                VfsNode::file(
                                    "explorer.exe",
                                    "2026-12-13 08:15",
                                    "MZ_EXPLORER_BINARY",
                                ),
                            ],
                        ),
                        VfsNode::file(
                            "win.ini",
                            "2026-12-13 08:15",
                            "; for 16-bit app support\r\n[fonts]\r\n[extensions]\r\n",
                        ),
                        VfsNode::file(
                            "system.ini",
                            "2026-12-13 08:15",
                            "[386Enh]\r\nwoafont=dosapp.fon\r\n",
                        ),
                        VfsNode::file(
                            "setup.log",
                            "2026-12-13 08:16",
                            "vibeOS NT 5.1 setup completed.\r\n",
                        ),
                    ],
                ),
                VfsNode::folder(
                    "Program Files",
                    "2026-12-13 08:20",
                    vec![
                        VfsNode::folder(
                            "Internet Explorer",
                            "2026-12-13 08:20",
                            vec![VfsNode::file(
                                "iexplore.exe",
                                "2026-12-13 08:20",
                                "MZ_IEXPLORE_BINARY",
                            )],
                        ),
                        VfsNode::folder(
                            "Windows Media Player",
                            "2026-12-13 08:20",
                            vec![VfsNode::file(
                                "wmplayer.exe",
                                "2026-12-13 08:20",
                                "MZ_WMPLAYER_BINARY",
                            )],
                        ),
                    ],
                ),
                VfsNode::folder(
                    "Users",
                    "2026-12-13 08:25",
                    vec![VfsNode::folder(
                        "Darcy Reed",
                        "2026-12-13 08:25",
                        vec![
                            VfsNode::folder(
                                "Desktop",
                                "2026-12-13 09:00",
                                vec![
                                    VfsNode::file(
                                        "Welcome.txt",
                                        "2026-12-13 09:00",
                                        "Welcome to vibeOS, Darcy Reed!\r\n",
                                    ),
                                    desktop_ini,
                                ],
                            ),
                            VfsNode::folder(
                                "Documents",
                                "2026-12-13 09:05",
                                vec![
                                    VfsNode::file(
                                        "Notes.txt",
                                        "2026-12-13 09:05",
                                        "Wave 312 Explorer notes.\r\n",
                                    ),
                                    VfsNode::file(
                                        "startup.bat",
                                        "2026-12-13 09:06",
                                        "@echo off\r\necho Hello from vibeDOS\r\n",
                                    ),
                                ],
                            ),
                            VfsNode::folder(
                                "Downloads",
                                "2026-12-13 09:10",
                                vec![VfsNode::file(
                                    "vibeos-tools.exe",
                                    "2026-12-13 09:10",
                                    "MZ_TOOLS_BINARY",
                                )],
                            ),
                            VfsNode::folder(
                                "Pictures",
                                "2026-12-13 09:12",
                                vec![VfsNode::file("Bliss.bmp", "2026-12-13 09:12", "BM6_BLISS")],
                            ),
                            VfsNode::folder(
                                "Music",
                                "2026-12-13 09:15",
                                vec![VfsNode::file(
                                    "Startup.wav",
                                    "2026-12-13 09:15",
                                    "RIFF_WAVE",
                                )],
                            ),
                            VfsNode::folder(
                                "Videos",
                                "2026-12-13 09:18",
                                vec![VfsNode::file(
                                    "Demo.avi",
                                    "2026-12-13 09:18",
                                    "RIFF_AVI_DATA",
                                )],
                            ),
                        ],
                    )],
                ),
            ],
        );

        let d_drive = VfsNode::drive(
            "D:",
            vec![VfsNode::file(
                "autorun.inf",
                "2026-12-13 08:00",
                "[autorun]\r\nopen=setup.exe\r\n",
            )],
        );

        let control_panel = VfsNode::special("Control Panel", Vec::new());
        let network = VfsNode::special(
            "Network",
            vec![VfsNode::folder("VIBEOS-PC", "2026-12-13 09:00", Vec::new())],
        );
        let recycle_bin = VfsNode::special("Recycle Bin", Vec::new());

        let initial_path = "C:\\Users\\Darcy Reed".to_string();
        Self {
            roots: vec![c_drive, d_drive, control_panel, network, recycle_bin],
            address_bar_input: initial_path.clone(),
            current_path: initial_path,
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            selected_names: Vec::new(),
            view_mode: ExplorerViewMode::Details,
            sort_column: ExplorerSortColumn::Name,
            sort_order: ExplorerSortOrder::Ascending,
            search_query: String::new(),
            show_hidden_files: false,
            hide_known_extensions: false,
            clipboard: None,
        }
    }

    /// Normalize a Windows or shell path (handles `/` -> `\`, trailing `\`, drive roots).
    pub fn normalize_path(raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return "Computer".to_string();
        }
        let replaced = trimmed.replace('/', "\\");
        let lower = replaced.to_ascii_lowercase();
        if lower == "computer" || lower == "my computer" || lower == "this pc" {
            return "Computer".to_string();
        }
        if lower == "control panel" {
            return "Control Panel".to_string();
        }
        if lower == "network" || lower == "my network places" {
            return "Network".to_string();
        }
        if lower == "recycle bin" {
            return "Recycle Bin".to_string();
        }
        // Drive root like "c:" or "c:\"
        let bytes = replaced.as_bytes();
        if bytes.len() == 2 && bytes[1] == b':' {
            let mut s = String::new();
            s.push((bytes[0] as char).to_ascii_uppercase());
            s.push_str(":\\");
            return s;
        }
        if bytes.len() == 3 && bytes[1] == b':' && bytes[2] == b'\\' {
            let mut s = String::new();
            s.push((bytes[0] as char).to_ascii_uppercase());
            s.push_str(":\\");
            return s;
        }
        // Strip trailing backslashes for non-root paths
        let without_trailing = replaced.trim_end_matches('\\');
        let parts: Vec<&str> = without_trailing
            .split('\\')
            .filter(|p| !p.is_empty())
            .collect();
        if parts.is_empty() {
            return "Computer".to_string();
        }
        let mut out = String::new();
        for (idx, seg) in parts.iter().enumerate() {
            if idx == 0 && seg.len() == 2 && seg.as_bytes()[1] == b':' {
                out.push((seg.as_bytes()[0] as char).to_ascii_uppercase());
                out.push(':');
            } else {
                if idx > 0 {
                    out.push('\\');
                }
                out.push_str(seg);
            }
        }
        if parts.len() == 1 && out.len() == 2 && out.ends_with(':') {
            out.push('\\');
        }
        out
    }

    fn path_segments(normalized: &str) -> Vec<String> {
        if normalized.eq_ignore_ascii_case("Computer") {
            return Vec::new();
        }
        normalized
            .split('\\')
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .collect()
    }

    fn find_node(&self, normalized: &str) -> Option<&VfsNode> {
        let segs = Self::path_segments(normalized);
        if segs.is_empty() {
            return None;
        }
        let mut current = self
            .roots
            .iter()
            .find(|r| r.name.eq_ignore_ascii_case(&segs[0]))?;
        for seg in &segs[1..] {
            current = current
                .children
                .iter()
                .find(|c| c.name.eq_ignore_ascii_case(seg))?;
        }
        Some(current)
    }

    fn find_node_mut(&mut self, normalized: &str) -> Option<&mut VfsNode> {
        let segs = Self::path_segments(normalized);
        if segs.is_empty() {
            return None;
        }
        let mut current = self
            .roots
            .iter_mut()
            .find(|r| r.name.eq_ignore_ascii_case(&segs[0]))?;
        for seg in &segs[1..] {
            current = current
                .children
                .iter_mut()
                .find(|c| c.name.eq_ignore_ascii_case(seg))?;
        }
        Some(current)
    }

    fn canonical_path(&self, normalized: &str) -> Option<String> {
        if normalized.eq_ignore_ascii_case("Computer") {
            return Some("Computer".to_string());
        }
        let segs = Self::path_segments(normalized);
        if segs.is_empty() {
            return Some("Computer".to_string());
        }
        let mut current = self
            .roots
            .iter()
            .find(|r| r.name.eq_ignore_ascii_case(&segs[0]))?;
        let mut parts = vec![current.name.clone()];
        for seg in &segs[1..] {
            current = current
                .children
                .iter()
                .find(|c| c.name.eq_ignore_ascii_case(seg))?;
            parts.push(current.name.clone());
        }
        if !current.is_container() {
            return None;
        }
        if parts.len() == 1 && parts[0].ends_with(':') {
            Some(format!("{}\\", parts[0]))
        } else {
            Some(parts.join("\\"))
        }
    }

    /// Navigate to a directory path, pushing the previous path onto `back_stack`.
    pub fn navigate(&mut self, path: &str) -> bool {
        let norm = Self::normalize_path(path);
        let Some(canonical) = self.canonical_path(&norm) else {
            return false;
        };
        if !canonical.eq_ignore_ascii_case(&self.current_path) {
            self.back_stack.push(self.current_path.clone());
            self.forward_stack.clear();
            self.current_path = canonical.clone();
        }
        self.address_bar_input = canonical;
        self.selected_names.clear();
        true
    }

    /// Navigate back in history.
    pub fn go_back(&mut self) -> bool {
        let Some(prev) = self.back_stack.pop() else {
            return false;
        };
        self.forward_stack.push(self.current_path.clone());
        self.current_path = prev.clone();
        self.address_bar_input = prev;
        self.selected_names.clear();
        true
    }

    /// Navigate forward in history.
    pub fn go_forward(&mut self) -> bool {
        let Some(next) = self.forward_stack.pop() else {
            return false;
        };
        self.back_stack.push(self.current_path.clone());
        self.current_path = next.clone();
        self.address_bar_input = next;
        self.selected_names.clear();
        true
    }

    /// Navigate one level up in the hierarchy (`C:\Users\Darcy Reed` -> `C:\Users` -> `C:\` -> `Computer`).
    pub fn go_up(&mut self) -> bool {
        if self.current_path.eq_ignore_ascii_case("Computer") {
            return false;
        }
        let segs = Self::path_segments(&self.current_path);
        if segs.len() <= 1 {
            return self.navigate("Computer");
        }
        let parent_segs = &segs[..segs.len() - 1];
        let parent = if parent_segs.len() == 1 && parent_segs[0].ends_with(':') {
            format!("{}\\", parent_segs[0])
        } else {
            parent_segs.join("\\")
        };
        self.navigate(&parent)
    }

    /// Edit the address bar text buffer.
    pub fn set_address_bar_input(&mut self, path: &str) {
        self.address_bar_input = path.to_string();
    }

    /// Press Enter in the address bar to navigate to `address_bar_input`.
    pub fn commit_address_bar(&mut self) -> bool {
        let target = self.address_bar_input.clone();
        self.navigate(&target)
    }

    /// Update the live search filter query.
    pub fn search_filter(&mut self, query: &str) {
        self.search_query = query.trim().to_string();
    }

    /// Change the active view mode (`Details`, `LargeIcons`, `Tiles`, `List`).
    pub fn set_view_mode(&mut self, mode: ExplorerViewMode) {
        self.view_mode = mode;
    }

    /// Click a Details column header to sort (toggles order if already active).
    pub fn set_sort(&mut self, column: ExplorerSortColumn) {
        if self.sort_column == column {
            self.sort_order = match self.sort_order {
                ExplorerSortOrder::Ascending => ExplorerSortOrder::Descending,
                ExplorerSortOrder::Descending => ExplorerSortOrder::Ascending,
            };
        } else {
            self.sort_column = column;
            self.sort_order = ExplorerSortOrder::Ascending;
        }
    }

    /// Select an item by name (`additive == true` simulates Ctrl+Click).
    pub fn select_item(&mut self, name: &str, additive: bool) {
        if !additive {
            self.selected_names.clear();
        }
        if !self
            .selected_names
            .iter()
            .any(|s| s.eq_ignore_ascii_case(name))
        {
            self.selected_names.push(name.to_string());
        }
    }

    /// Clear selection.
    pub fn clear_selection(&mut self) {
        self.selected_names.clear();
    }

    /// Create a new folder in the current directory.
    pub fn create_folder(&mut self, name: &str) -> Result<String, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('/') {
            return Err("Invalid folder name".to_string());
        }
        let cur = self.current_path.clone();
        let Some(dir) = self.find_node_mut(&cur) else {
            return Err("Cannot create folder at root Computer view".to_string());
        };
        if dir
            .children
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(trimmed))
        {
            return Err(format!("Folder '{}' already exists", trimmed));
        }
        dir.children
            .push(VfsNode::folder(trimmed, "2026-12-13 12:00", Vec::new()));
        Ok(Self::join_child_path(&cur, trimmed))
    }

    /// Create a new file with initial text content in the current directory.
    pub fn create_file(&mut self, name: &str, content: &str) -> Result<String, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('/') {
            return Err("Invalid file name".to_string());
        }
        let cur = self.current_path.clone();
        let Some(dir) = self.find_node_mut(&cur) else {
            return Err("Cannot create file at root Computer view".to_string());
        };
        if dir
            .children
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(trimmed))
        {
            return Err(format!("File '{}' already exists", trimmed));
        }
        dir.children
            .push(VfsNode::file(trimmed, "2026-12-13 12:00", content));
        Ok(Self::join_child_path(&cur, trimmed))
    }

    /// Rename the first selected item in the current directory.
    pub fn rename_selected(&mut self, new_name: &str) -> Result<String, String> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() || trimmed.contains('\\') || trimmed.contains('/') {
            return Err("Invalid item name".to_string());
        }
        let Some(old_name) = self.selected_names.first().cloned() else {
            return Err("No item selected".to_string());
        };
        let cur = self.current_path.clone();
        let Some(dir) = self.find_node_mut(&cur) else {
            return Err("Cannot rename at root Computer view".to_string());
        };
        if dir
            .children
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(trimmed) && !c.name.eq_ignore_ascii_case(&old_name))
        {
            return Err(format!("Item '{}' already exists", trimmed));
        }
        let Some(target) = dir
            .children
            .iter_mut()
            .find(|c| c.name.eq_ignore_ascii_case(&old_name))
        else {
            return Err("Selected item not found".to_string());
        };
        target.name = trimmed.to_string();
        self.selected_names = vec![trimmed.to_string()];
        Ok(Self::join_child_path(&cur, trimmed))
    }

    /// Delete all selected items (moves to `Recycle Bin`, or permanently removes if already there).
    pub fn delete_selected(&mut self) -> usize {
        if self.selected_names.is_empty() {
            return 0;
        }
        let cur = self.current_path.clone();
        let in_recycle = cur.eq_ignore_ascii_case("Recycle Bin");
        let selected = self.selected_names.clone();
        let mut removed = Vec::new();
        if let Some(dir) = self.find_node_mut(&cur) {
            let mut i = 0;
            while i < dir.children.len() {
                if selected
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(&dir.children[i].name))
                {
                    removed.push(dir.children.remove(i));
                } else {
                    i += 1;
                }
            }
        }
        let count = removed.len();
        if !in_recycle && count > 0 {
            if let Some(bin) = self.find_node_mut("Recycle Bin") {
                bin.children.extend(removed);
            }
        }
        self.selected_names.clear();
        count
    }

    /// Copy selected items into the Explorer clipboard.
    pub fn copy_selected(&mut self) -> usize {
        let items = self.collect_selected_nodes(false);
        let count = items.len();
        if count > 0 {
            self.clipboard = Some((ExplorerClipboardMode::Copy, items));
        }
        count
    }

    /// Cut selected items into the Explorer clipboard.
    pub fn cut_selected(&mut self) -> usize {
        let items = self.collect_selected_nodes(true);
        let count = items.len();
        if count > 0 {
            self.clipboard = Some((ExplorerClipboardMode::Cut, items));
            self.selected_names.clear();
        }
        count
    }

    fn collect_selected_nodes(&mut self, remove: bool) -> Vec<VfsNode> {
        let cur = self.current_path.clone();
        let selected = self.selected_names.clone();
        let mut out = Vec::new();
        if let Some(dir) = self.find_node_mut(&cur) {
            if remove {
                let mut i = 0;
                while i < dir.children.len() {
                    if selected
                        .iter()
                        .any(|s| s.eq_ignore_ascii_case(&dir.children[i].name))
                    {
                        out.push(dir.children.remove(i));
                    } else {
                        i += 1;
                    }
                }
            } else {
                for child in &dir.children {
                    if selected.iter().any(|s| s.eq_ignore_ascii_case(&child.name)) {
                        out.push(child.clone());
                    }
                }
            }
        }
        out
    }

    /// Paste clipboard items into the current directory, disambiguating name collisions.
    pub fn paste(&mut self) -> usize {
        let Some((mode, nodes)) = self.clipboard.clone() else {
            return 0;
        };
        let cur = self.current_path.clone();
        let Some(dir) = self.find_node_mut(&cur) else {
            return 0;
        };
        let mut pasted = 0usize;
        for mut node in nodes {
            let base = node.name.clone();
            if dir
                .children
                .iter()
                .any(|c| c.name.eq_ignore_ascii_case(&base))
            {
                let mut suffix = 2u32;
                loop {
                    let candidate = Self::copy_name(&base, suffix);
                    if !dir
                        .children
                        .iter()
                        .any(|c| c.name.eq_ignore_ascii_case(&candidate))
                    {
                        node.name = candidate;
                        break;
                    }
                    suffix += 1;
                }
            }
            dir.children.push(node);
            pasted += 1;
        }
        if mode == ExplorerClipboardMode::Cut {
            self.clipboard = None;
        }
        pasted
    }

    fn copy_name(name: &str, idx: u32) -> String {
        if let Some(dot) = name.rfind('.') {
            if dot > 0 {
                return format!("{} - Copy ({}){}", &name[..dot], idx, &name[dot..]);
            }
        }
        format!("{} - Copy ({})", name, idx)
    }

    /// Double-click an item by name in the current view.
    pub fn double_click_item(&mut self, name: &str) -> ExplorerOpenAction {
        if self.current_path.eq_ignore_ascii_case("Computer") {
            if name.eq_ignore_ascii_case("Control Panel") {
                return ExplorerOpenAction::OpenControlPanel;
            }
            let target = if name.ends_with(':') {
                format!("{}\\", name)
            } else {
                name.to_string()
            };
            if self.navigate(&target) {
                return ExplorerOpenAction::EnteredFolder(self.current_path.clone());
            }
            return ExplorerOpenAction::NoOp;
        }

        let cur = self.current_path.clone();
        let node = match self.find_node(&cur) {
            Some(dir) => dir
                .children
                .iter()
                .find(|c| c.name.eq_ignore_ascii_case(name))
                .cloned(),
            None => None,
        };
        let Some(item) = node else {
            return ExplorerOpenAction::NoOp;
        };

        if item.is_container() {
            let child_path = Self::join_child_path(&cur, &item.name);
            if self.navigate(&child_path) {
                return ExplorerOpenAction::EnteredFolder(self.current_path.clone());
            }
            return ExplorerOpenAction::NoOp;
        }

        let lower = item.name.to_ascii_lowercase();
        let full_path = Self::join_child_path(&cur, &item.name);
        if lower.ends_with(".txt")
            || lower.ends_with(".ini")
            || lower.ends_with(".log")
            || lower.ends_with(".bat")
            || lower.ends_with(".inf")
        {
            ExplorerOpenAction::OpenInNotepad(full_path, item.content)
        } else if lower.ends_with(".exe") {
            ExplorerOpenAction::LaunchExe(item.name)
        } else {
            ExplorerOpenAction::NoOp
        }
    }

    fn join_child_path(parent: &str, child: &str) -> String {
        if parent.eq_ignore_ascii_case("Computer") {
            if child.ends_with(':') {
                format!("{}\\", child)
            } else {
                child.to_string()
            }
        } else if parent.ends_with('\\') {
            format!("{}{}", parent, child)
        } else {
            format!("{}\\{}", parent, child)
        }
    }

    fn display_name_for(&self, node: &VfsNode) -> String {
        if self.hide_known_extensions && !node.is_container() {
            if let Some(dot) = node.name.rfind('.') {
                if dot > 0 {
                    return node.name[..dot].to_string();
                }
            }
        }
        node.name.clone()
    }

    /// Return filtered and sorted entries for the current directory.
    pub fn current_entries(&self) -> Vec<ExplorerListItem> {
        let source: Vec<&VfsNode> = if self.current_path.eq_ignore_ascii_case("Computer") {
            self.roots.iter().collect()
        } else {
            match self.find_node(&self.current_path) {
                Some(dir) => dir.children.iter().collect(),
                None => Vec::new(),
            }
        };

        let q = self.search_query.to_ascii_lowercase();
        let mut items: Vec<ExplorerListItem> = source
            .into_iter()
            .filter(|n| self.show_hidden_files || !n.hidden)
            .filter(|n| q.is_empty() || n.name.to_ascii_lowercase().contains(&q))
            .map(|n| ExplorerListItem {
                name: n.name.clone(),
                display_name: self.display_name_for(n),
                full_path: Self::join_child_path(&self.current_path, &n.name),
                kind: n.kind,
                date_modified: n.date_modified.clone(),
                item_type: n.item_type().to_string(),
                size_bytes: n.size_bytes(),
                selected: self
                    .selected_names
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(&n.name)),
            })
            .collect();

        let col = self.sort_column;
        let ord = self.sort_order;
        items.sort_by(|a, b| {
            // Folders/drives always group ahead of files like real defview.cpp.
            let a_dir = !matches!(a.kind, VfsEntryKind::File);
            let b_dir = !matches!(b.kind, VfsEntryKind::File);
            if a_dir != b_dir {
                return if a_dir {
                    core::cmp::Ordering::Less
                } else {
                    core::cmp::Ordering::Greater
                };
            }
            let cmp = match col {
                ExplorerSortColumn::Name => a
                    .name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase()),
                ExplorerSortColumn::DateModified => a.date_modified.cmp(&b.date_modified),
                ExplorerSortColumn::ItemType => a.item_type.cmp(&b.item_type),
                ExplorerSortColumn::Size => a.size_bytes.cmp(&b.size_bytes),
            };
            match ord {
                ExplorerSortOrder::Ascending => cmp,
                ExplorerSortOrder::Descending => cmp.reverse(),
            }
        });
        items
    }

    /// Authentic status bar text (`"N items"` or `"N items | M items selected"`).
    pub fn status_bar_text(&self) -> String {
        let entries = self.current_entries();
        let total = entries.len();
        let selected = entries.iter().filter(|e| e.selected).count();
        let total_str = if total == 1 {
            "1 item".to_string()
        } else {
            format!("{} items", total)
        };
        if selected == 0 {
            total_str
        } else if selected == 1 {
            format!("{} | 1 item selected", total_str)
        } else {
            format!("{} | {} items selected", total_str, selected)
        }
    }
}

// ============================================================================
// 3. Ground-Up NT 5.1 Internet Explorer (inetcore/shdocvw)
// ============================================================================

/// Rendered DOM block parsed from HTML.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IeDomBlock {
    Heading { level: u8, text: String },
    Paragraph(String),
    Link { text: String, href: String },
    Input { name: String, value: String, placeholder: String },
    HorizontalRule,
}

/// Tab loading state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IeLoadState {
    Idle,
    Loading,
    Complete,
    Error(String),
}

/// Single Internet Explorer browser tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IeTab {
    pub title: String,
    pub url: String,
    pub back_stack: Vec<String>,
    pub forward_stack: Vec<String>,
    pub load_state: IeLoadState,
    pub raw_html: String,
    pub dom_blocks: Vec<IeDomBlock>,
}

/// Parse HTML into an optional `<title>` and a list of rendered `IeDomBlock`s.
///
/// Strips `<script>...</script>` and `<style>...</style>` blocks completely,
/// and renders `<h1>`..`<h3>`, `<p>`, `<a href="...">`, `<input>`, and `<hr>`.
pub fn parse_html_to_blocks(html: &str) -> (Option<String>, Vec<IeDomBlock>) {
    let cleaned = strip_tag_pair(html, "script");
    let cleaned = strip_tag_pair(&cleaned, "style");

    let title = extract_tag_inner(&cleaned, "title").map(|t| decode_html_entities(t.trim()));
    let mut blocks = Vec::new();
    let lower = cleaned.to_ascii_lowercase();
    let bytes = cleaned.as_bytes();
    let mut pos = 0usize;

    while pos < bytes.len() {
        let Some(lt_rel) = cleaned[pos..].find('<') else {
            break;
        };
        let tag_start = pos + lt_rel;
        let Some(gt_rel) = cleaned[tag_start..].find('>') else {
            break;
        };
        let tag_end = tag_start + gt_rel;
        let tag_content = cleaned[tag_start + 1..tag_end].trim();
        let tag_lower = lower[tag_start + 1..tag_end].trim();

        if tag_lower.starts_with("hr")
            && (tag_lower.len() == 2
                || tag_lower.as_bytes()[2].is_ascii_whitespace()
                || tag_lower.as_bytes()[2] == b'/')
        {
            blocks.push(IeDomBlock::HorizontalRule);
            pos = tag_end + 1;
            continue;
        }

        if tag_lower.starts_with("input")
            && (tag_lower.len() == 5
                || tag_lower.as_bytes()[5].is_ascii_whitespace()
                || tag_lower.as_bytes()[5] == b'/')
        {
            let name = extract_attr(tag_content, "name").unwrap_or_default();
            let value = extract_attr(tag_content, "value").unwrap_or_default();
            let placeholder = extract_attr(tag_content, "placeholder").unwrap_or_default();
            blocks.push(IeDomBlock::Input {
                name: decode_html_entities(&name),
                value: decode_html_entities(&value),
                placeholder: decode_html_entities(&placeholder),
            });
            pos = tag_end + 1;
            continue;
        }

        if let Some((tag_name, level)) = match_heading_open(tag_lower) {
            let close_pat = format!("</{}", tag_name);
            if let Some(close_rel) = lower[tag_end + 1..].find(&close_pat) {
                let inner = &cleaned[tag_end + 1..tag_end + 1 + close_rel];
                let text = decode_html_entities(&strip_all_tags(inner));
                if !text.is_empty() {
                    blocks.push(IeDomBlock::Heading { level, text });
                }
                let after = tag_end + 1 + close_rel;
                pos = cleaned[after..]
                    .find('>')
                    .map_or(bytes.len(), |r| after + r + 1);
                continue;
            }
        }

        if tag_lower == "a" || tag_lower.starts_with("a ") || tag_lower.starts_with("a\t") {
            let href = extract_attr(tag_content, "href").unwrap_or_default();
            if let Some(close_rel) = lower[tag_end + 1..].find("</a") {
                let inner = &cleaned[tag_end + 1..tag_end + 1 + close_rel];
                let text = decode_html_entities(&strip_all_tags(inner));
                let display = if text.is_empty() { href.clone() } else { text };
                blocks.push(IeDomBlock::Link {
                    text: display,
                    href: decode_html_entities(&href),
                });
                let after = tag_end + 1 + close_rel;
                pos = cleaned[after..]
                    .find('>')
                    .map_or(bytes.len(), |r| after + r + 1);
                continue;
            }
        }

        if tag_lower == "p" || tag_lower.starts_with("p ") || tag_lower.starts_with("p\t") {
            if let Some(close_rel) = lower[tag_end + 1..].find("</p") {
                let inner = &cleaned[tag_end + 1..tag_end + 1 + close_rel];
                let text = decode_html_entities(&strip_all_tags(inner));
                if !text.is_empty() {
                    blocks.push(IeDomBlock::Paragraph(text));
                }
                // Also extract inline links inside the paragraph so they remain clickable.
                extract_inline_links(inner, &mut blocks);
                let after = tag_end + 1 + close_rel;
                pos = cleaned[after..]
                    .find('>')
                    .map_or(bytes.len(), |r| after + r + 1);
                continue;
            }
        }

        pos = tag_end + 1;
    }

    (title, blocks)
}

fn match_heading_open(tag_lower: &str) -> Option<(&'static str, u8)> {
    for (name, lvl) in [("h1", 1u8), ("h2", 2u8), ("h3", 3u8)] {
        if tag_lower == name
            || (tag_lower.starts_with(name)
                && tag_lower
                    .as_bytes()
                    .get(2)
                    .is_some_and(|b| b.is_ascii_whitespace()))
        {
            return Some((name, lvl));
        }
    }
    None
}

fn extract_inline_links(inner: &str, out: &mut Vec<IeDomBlock>) {
    let lower = inner.to_ascii_lowercase();
    let mut pos = 0usize;
    while pos < inner.len() {
        let Some(rel) = lower[pos..].find("<a") else {
            break;
        };
        let start = pos + rel;
        let next_ch = lower.as_bytes().get(start + 2).copied().unwrap_or(b' ');
        if next_ch != b' ' && next_ch != b'\t' && next_ch != b'>' {
            pos = start + 2;
            continue;
        }
        let Some(gt_rel) = inner[start..].find('>') else {
            break;
        };
        let gt = start + gt_rel;
        let open_tag = &inner[start + 1..gt];
        let href = extract_attr(open_tag, "href").unwrap_or_default();
        let Some(close_rel) = lower[gt + 1..].find("</a") else {
            break;
        };
        let link_inner = &inner[gt + 1..gt + 1 + close_rel];
        let text = decode_html_entities(&strip_all_tags(link_inner));
        if !href.is_empty() {
            out.push(IeDomBlock::Link {
                text: if text.is_empty() { href.clone() } else { text },
                href: decode_html_entities(&href),
            });
        }
        pos = gt + 1 + close_rel + 3;
    }
}

fn strip_tag_pair(html: &str, tag: &str) -> String {
    let open_pat = format!("<{}", tag);
    let close_pat = format!("</{}", tag);
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(start) = lower.find(&open_pat) else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let after_open = &lower[start..];
        if let Some(close_rel) = after_open.find(&close_pat) {
            let after_close = &rest[start + close_rel..];
            if let Some(gt) = after_close.find('>') {
                rest = &after_close[gt + 1..];
            } else {
                break;
            }
        } else {
            break;
        }
    }
    out
}

fn extract_tag_inner<'a>(html: &'a str, tag: &str) -> Option<&'a str> {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{}", tag);
    let close_pat = format!("</{}", tag);
    let start = lower.find(&open_pat)?;
    let gt = start + html[start..].find('>')?;
    let end = gt + 1 + lower[gt + 1..].find(&close_pat)?;
    Some(&html[gt + 1..end])
}

fn extract_attr(tag_content: &str, attr_name: &str) -> Option<String> {
    let lower = tag_content.to_ascii_lowercase();
    let needle = format!("{}=", attr_name.to_ascii_lowercase());
    let idx = lower.find(&needle)?;
    let rest = tag_content[idx + needle.len()..].trim_start();
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"').unwrap_or(stripped.len());
        Some(stripped[..end].to_string())
    } else if let Some(stripped) = rest.strip_prefix('\'') {
        let end = stripped.find('\'').unwrap_or(stripped.len());
        Some(stripped[..end].to_string())
    } else {
        let end = rest
            .find(|c: char| c.is_ascii_whitespace() || c == '/' || c == '>')
            .unwrap_or(rest.len());
        Some(rest[..end].to_string())
    }
}

fn strip_all_tags(s: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let mut collapsed = String::new();
    let mut prev_ws = false;
    for ch in out.trim().chars() {
        if ch.is_ascii_whitespace() {
            if !prev_ws {
                collapsed.push(' ');
                prev_ws = true;
            }
        } else {
            collapsed.push(ch);
            prev_ws = false;
        }
    }
    collapsed
}

fn decode_html_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

/// Built-in HTML pages for Internet Explorer.
pub fn builtin_ie_page(url: &str) -> Option<&'static str> {
    let norm = url.trim().to_ascii_lowercase();
    match norm.as_str() {
        "about:blank" => Some("<html><head><title>about:blank</title></head><body></body></html>"),
        "about:tabs" => Some(
            "<html><head><title>New Tab</title></head><body>\
             <h1>You have opened a new tab</h1>\
             <p>Choose a destination below or enter a Web address in the address bar.</p>\
             <hr>\
             <a href=\"http://msn.com\">MSN Home</a>\
             <a href=\"http://google.com\">Google Search</a>\
             <a href=\"https://vibeos.fracit.al\">vibeOS Portal</a>\
             </body></html>",
        ),
        "http://msn.com" | "https://msn.com" | "http://www.msn.com" | "https://www.msn.com" => {
            Some(
                "<html><head><title>MSN.com</title></head><body>\
                 <h1>MSN</h1>\
                 <p>Welcome to MSN on Windows Internet Explorer.</p>\
                 <input name=\"q\" placeholder=\"Search the Web with MSN\" value=\"\">\
                 <hr>\
                 <h2>Top Links</h2>\
                 <a href=\"http://google.com\">Google</a>\
                 <a href=\"https://vibeos.fracit.al\">vibeOS Home</a>\
                 </body></html>",
            )
        }
        "http://google.com"
        | "https://google.com"
        | "http://www.google.com"
        | "https://www.google.com" => Some(
            "<html><head><title>Google</title></head><body>\
             <h1>Google</h1>\
             <input name=\"q\" placeholder=\"Google Search\" value=\"\">\
             <p>Search the world's information, including webpages, images, and more.</p>\
             <hr>\
             <a href=\"http://msn.com\">MSN</a>\
             <a href=\"https://vibeos.fracit.al\">vibeOS</a>\
             </body></html>",
        ),
        "https://vibeos.fracit.al" | "http://vibeos.fracit.al" => Some(
            "<html><head><title>vibeOS</title></head><body>\
             <h1>vibeOS</h1>\
             <p>Native Windows desktop and DOS/NT5.1 shell powered by vibe-win.</p>\
             <hr>\
             <h3>Quick Links</h3>\
             <a href=\"http://msn.com\">MSN Portal</a>\
             <a href=\"http://google.com\">Google</a>\
             <a href=\"about:tabs\">New Tab Page</a>\
             </body></html>",
        ),
        _ => None,
    }
}

/// Ground-up NT 5.1 Internet Explorer browser engine.
#[derive(Debug, Clone)]
pub struct Nt51InternetExplorer {
    pub tabs: Vec<IeTab>,
    pub active_tab: usize,
    pub home_url: String,
    pub favorites: Vec<(String, String)>,
    pub address_bar: String,
}

impl Default for Nt51InternetExplorer {
    fn default() -> Self {
        Self::new()
    }
}

impl Nt51InternetExplorer {
    pub fn new() -> Self {
        let home = "http://msn.com".to_string();
        let mut ie = Self {
            tabs: vec![Self::make_tab("about:blank")],
            active_tab: 0,
            home_url: home.clone(),
            favorites: vec![
                ("MSN".to_string(), "http://msn.com".to_string()),
                ("Google".to_string(), "http://google.com".to_string()),
                ("vibeOS".to_string(), "https://vibeos.fracit.al".to_string()),
            ],
            address_bar: home.clone(),
        };
        ie.load_url_into_active(&home, false);
        ie
    }

    fn make_tab(url: &str) -> IeTab {
        let html = builtin_ie_page(url).unwrap_or("");
        let (title, blocks) = parse_html_to_blocks(html);
        IeTab {
            title: title.unwrap_or_else(|| url.to_string()),
            url: url.to_string(),
            back_stack: Vec::new(),
            forward_stack: Vec::new(),
            load_state: IeLoadState::Complete,
            raw_html: html.to_string(),
            dom_blocks: blocks,
        }
    }

    pub fn current_tab(&self) -> &IeTab {
        &self.tabs[self.active_tab]
    }

    pub fn current_tab_mut(&mut self) -> &mut IeTab {
        &mut self.tabs[self.active_tab]
    }

    /// Navigate the active tab to `url`, pushing the previous URL onto `back_stack`.
    pub fn navigate(&mut self, url: &str) {
        let normalized = Self::normalize_url(url);
        self.load_url_into_active(&normalized, true);
    }

    fn normalize_url(raw: &str) -> String {
        let t = raw.trim();
        if t.is_empty() {
            return "about:blank".to_string();
        }
        let lower = t.to_ascii_lowercase();
        if lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("about:")
        {
            t.to_string()
        } else {
            format!("http://{}", t)
        }
    }

    fn load_url_into_active(&mut self, url: &str, push_history: bool) {
        let tab = &mut self.tabs[self.active_tab];
        if push_history && !tab.url.is_empty() && tab.url != url {
            tab.back_stack.push(tab.url.clone());
            tab.forward_stack.clear();
        }
        tab.url = url.to_string();
        if let Some(html) = builtin_ie_page(url) {
            let (title, blocks) = parse_html_to_blocks(html);
            tab.title = title.unwrap_or_else(|| url.to_string());
            tab.raw_html = html.to_string();
            tab.dom_blocks = blocks;
            tab.load_state = IeLoadState::Complete;
        } else {
            tab.title = url.to_string();
            tab.raw_html = format!(
                "<html><head><title>{}</title></head><body><h1>{}</h1><p>Ready to load remote HTML.</p></body></html>",
                url, url
            );
            let (_, blocks) = parse_html_to_blocks(&tab.raw_html);
            tab.dom_blocks = blocks;
            tab.load_state = IeLoadState::Loading;
        }
        self.address_bar = url.to_string();
    }

    /// Inject arbitrary fetched HTML into the active tab (for live network responses).
    pub fn load_fetched_html(&mut self, url: &str, html: &str) {
        let normalized = Self::normalize_url(url);
        let tab = &mut self.tabs[self.active_tab];
        if !tab.url.is_empty() && tab.url != normalized {
            tab.back_stack.push(tab.url.clone());
            tab.forward_stack.clear();
        }
        let (title, blocks) = parse_html_to_blocks(html);
        tab.url = normalized.clone();
        tab.title = title.unwrap_or_else(|| normalized.clone());
        tab.raw_html = html.to_string();
        tab.dom_blocks = blocks;
        tab.load_state = IeLoadState::Complete;
        self.address_bar = normalized;
    }

    /// Navigate back in the active tab's history.
    pub fn go_back(&mut self) -> bool {
        let prev = {
            let tab = &mut self.tabs[self.active_tab];
            let Some(p) = tab.back_stack.pop() else {
                return false;
            };
            tab.forward_stack.push(tab.url.clone());
            p
        };
        self.load_url_into_active(&prev, false);
        true
    }

    /// Navigate forward in the active tab's history.
    pub fn go_forward(&mut self) -> bool {
        let next = {
            let tab = &mut self.tabs[self.active_tab];
            let Some(n) = tab.forward_stack.pop() else {
                return false;
            };
            tab.back_stack.push(tab.url.clone());
            n
        };
        self.load_url_into_active(&next, false);
        true
    }

    /// Reload the active tab's current URL.
    pub fn refresh(&mut self) {
        let url = self.tabs[self.active_tab].url.clone();
        self.load_url_into_active(&url, false);
    }

    /// Navigate the active tab to `home_url`.
    pub fn go_home(&mut self) {
        let home = self.home_url.clone();
        self.navigate(&home);
    }

    /// Open a new tab (`about:tabs`) and switch to it.
    pub fn new_tab(&mut self) -> usize {
        let tab = Self::make_tab("about:tabs");
        self.address_bar = tab.url.clone();
        self.tabs.push(tab);
        self.active_tab = self.tabs.len() - 1;
        self.active_tab
    }

    /// Close tab at `idx`. Keeps at least one tab open (resets to `about:blank` if last).
    pub fn close_tab(&mut self, idx: usize) -> bool {
        if idx >= self.tabs.len() {
            return false;
        }
        if self.tabs.len() == 1 {
            self.tabs[0] = Self::make_tab("about:blank");
            self.active_tab = 0;
            self.address_bar = "about:blank".to_string();
            return true;
        }
        self.tabs.remove(idx);
        if self.active_tab >= self.tabs.len() {
            self.active_tab = self.tabs.len() - 1;
        }
        self.address_bar = self.tabs[self.active_tab].url.clone();
        true
    }

    /// Switch active tab.
    pub fn switch_tab(&mut self, idx: usize) -> bool {
        if idx >= self.tabs.len() {
            return false;
        }
        self.active_tab = idx;
        self.address_bar = self.tabs[idx].url.clone();
        true
    }

    /// Add the active tab's `(title, url)` to `favorites` if not already present.
    pub fn add_favorite(&mut self) -> bool {
        let tab = &self.tabs[self.active_tab];
        if self.favorites.iter().any(|(_, u)| u == &tab.url) {
            return false;
        }
        self.favorites.push((tab.title.clone(), tab.url.clone()));
        true
    }

    /// Click a rendered `IeDomBlock::Link` by block index and navigate to its `href`.
    pub fn click_link(&mut self, block_idx: usize) -> Option<String> {
        let href = match self.tabs[self.active_tab].dom_blocks.get(block_idx) {
            Some(IeDomBlock::Link { href, .. }) if !href.is_empty() => href.clone(),
            _ => return None,
        };
        self.navigate(&href);
        Some(self.tabs[self.active_tab].url.clone())
    }
}

// ============================================================================
// 4. Real Working Control Panel (Nt51ControlPanel)
// ============================================================================

/// Control Panel layout mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlPanelViewMode {
    Category,
    ClassicSmallIcons,
    ClassicLargeIcons,
}

/// Interactive Control Panel applet identifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelApplet {
    Home,
    SystemProperties,
    NetworkStatus,
    DisplayPersonalize,
    SoundVolume,
    DateTime,
    ProgramsFeatures,
    UserAccounts,
    FolderOptions,
}

impl ControlPanelApplet {
    /// All 8 interactive applets (excluding `Home`).
    pub const ALL_APPLETS: [ControlPanelApplet; 8] = [
        ControlPanelApplet::SystemProperties,
        ControlPanelApplet::NetworkStatus,
        ControlPanelApplet::DisplayPersonalize,
        ControlPanelApplet::SoundVolume,
        ControlPanelApplet::DateTime,
        ControlPanelApplet::ProgramsFeatures,
        ControlPanelApplet::UserAccounts,
        ControlPanelApplet::FolderOptions,
    ];

    pub fn title(self) -> &'static str {
        match self {
            ControlPanelApplet::Home => "Control Panel",
            ControlPanelApplet::SystemProperties => "System",
            ControlPanelApplet::NetworkStatus => "Network and Sharing Center",
            ControlPanelApplet::DisplayPersonalize => "Personalization and Display",
            ControlPanelApplet::SoundVolume => "Sound",
            ControlPanelApplet::DateTime => "Date and Time",
            ControlPanelApplet::ProgramsFeatures => "Programs and Features",
            ControlPanelApplet::UserAccounts => "User Accounts",
            ControlPanelApplet::FolderOptions => "Folder Options",
        }
    }
}

/// Category entry shown in Category View.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelCategory {
    pub title: &'static str,
    pub description: &'static str,
    pub applets: Vec<ControlPanelApplet>,
}

/// Live System Properties sub-page state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemPropertiesState {
    pub registered_owner: String,
    pub computer_name: String,
    pub edition: WinEdition,
    pub cpu_model: String,
    pub ram_mb: u32,
}

/// Live Network Status sub-page state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkStatusState {
    pub adapter_name: String,
    pub ipv4_address: String,
    pub subnet_mask: String,
    pub gateway: String,
    pub connected: bool,
    pub link_speed_mbps: u32,
    pub tx_packets: u64,
    pub rx_packets: u64,
}

/// Live Display & Personalize sub-page state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayPersonalizeState {
    pub wallpaper: String,
    pub available_wallpapers: Vec<String>,
    pub theme: String,
    pub available_themes: Vec<String>,
    pub resolution_w: u32,
    pub resolution_h: u32,
}

/// Live Sound & Volume sub-page state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoundVolumeState {
    pub device_name: String,
    pub volume_percent: u8,
    pub muted: bool,
}

/// Live Date & Time sub-page state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DateTimeState {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
    pub timezone: String,
    pub auto_dst: bool,
}

impl DateTimeState {
    pub fn formatted_clock(&self) -> String {
        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02} ({})",
            self.year, self.month, self.day, self.hour, self.minute, self.second, self.timezone
        )
    }
}

/// Installed program row in `Programs and Features`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledProgram {
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub size_kb: u32,
    pub install_date: String,
}

/// Live User Accounts sub-page state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserAccountsState {
    pub username: String,
    pub account_type: String,
    pub avatar: String,
    pub password_protected: bool,
}

/// Full interactive Control Panel supporting Category View, Classic View, and
/// all 8 live sub-pages.
#[derive(Debug, Clone)]
pub struct Nt51ControlPanel {
    pub edition: WinEdition,
    pub view_mode: ControlPanelViewMode,
    pub active_applet: ControlPanelApplet,
    pub history: Vec<ControlPanelApplet>,
    pub system: SystemPropertiesState,
    pub network: NetworkStatusState,
    pub display: DisplayPersonalizeState,
    pub sound: SoundVolumeState,
    pub date_time: DateTimeState,
    pub installed_programs: Vec<InstalledProgram>,
    pub user_account: UserAccountsState,
    pub folder_options: FolderOptionsSheet,
}

impl Nt51ControlPanel {
    pub fn new(edition: WinEdition) -> Self {
        let default_view = if edition.is_classic() {
            ControlPanelViewMode::ClassicSmallIcons
        } else {
            ControlPanelViewMode::Category
        };
        let default_theme = match edition {
            WinEdition::Win95 | WinEdition::Win98 | WinEdition::Win2000 => "Windows Classic",
            WinEdition::WinXp => "Windows XP (Luna Blue)",
            WinEdition::Win7 => "Windows 7 Aero",
            WinEdition::Win81 => "Windows 8.1",
            WinEdition::Win10 => "Windows 10 Light",
            WinEdition::Win11 => "Windows 11 Mica",
        };
        Self {
            edition,
            view_mode: default_view,
            active_applet: ControlPanelApplet::Home,
            history: Vec::new(),
            system: SystemPropertiesState {
                registered_owner: "Darcy Reed".to_string(),
                computer_name: "VIBEOS-PC".to_string(),
                edition,
                cpu_model: "vibeCPU x86_64 @ 3.20 GHz".to_string(),
                ram_mb: 4096,
            },
            network: NetworkStatusState {
                adapter_name: "vibeDOS Virtual Ethernet Adapter".to_string(),
                ipv4_address: "10.0.2.15".to_string(),
                subnet_mask: "255.255.255.0".to_string(),
                gateway: "10.0.2.2".to_string(),
                connected: true,
                link_speed_mbps: 1000,
                tx_packets: 142,
                rx_packets: 289,
            },
            display: DisplayPersonalizeState {
                wallpaper: "Bliss".to_string(),
                available_wallpapers: vec![
                    "Bliss".to_string(),
                    "Harmony".to_string(),
                    "Hero".to_string(),
                    "Bloom".to_string(),
                    "Teal Solid".to_string(),
                ],
                theme: default_theme.to_string(),
                available_themes: vec![
                    "Windows Classic".to_string(),
                    "Windows XP (Luna Blue)".to_string(),
                    "Windows 7 Aero".to_string(),
                    "Windows 10 Light".to_string(),
                    "Windows 11 Mica".to_string(),
                ],
                resolution_w: 1280,
                resolution_h: 720,
            },
            sound: SoundVolumeState {
                device_name: "vibeDOS Sound Blaster 16 / HDA".to_string(),
                volume_percent: 75,
                muted: false,
            },
            date_time: DateTimeState {
                year: 2026,
                month: 12,
                day: 13,
                hour: 18,
                minute: 30,
                second: 0,
                timezone: "UTC-05:00 Eastern Time".to_string(),
                auto_dst: true,
            },
            installed_programs: vec![
                InstalledProgram {
                    name: "Internet Explorer".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "6.0.2900".to_string(),
                    size_kb: 14200,
                    install_date: "2026-12-13".to_string(),
                },
                InstalledProgram {
                    name: "Windows Media Player".to_string(),
                    publisher: "Microsoft Corporation".to_string(),
                    version: "9.00.00.3250".to_string(),
                    size_kb: 18500,
                    install_date: "2026-12-13".to_string(),
                },
                InstalledProgram {
                    name: "vibeOS Guest Additions".to_string(),
                    publisher: "vibeOS Project".to_string(),
                    version: "1.0.312".to_string(),
                    size_kb: 6400,
                    install_date: "2026-12-13".to_string(),
                },
            ],
            user_account: UserAccountsState {
                username: "Darcy Reed".to_string(),
                account_type: "Administrator".to_string(),
                avatar: "butterfly".to_string(),
                password_protected: false,
            },
            folder_options: FolderOptionsSheet::new(edition),
        }
    }

    pub fn set_view_mode(&mut self, mode: ControlPanelViewMode) {
        self.view_mode = mode;
    }

    pub fn open_applet(&mut self, applet: ControlPanelApplet) {
        if self.active_applet != applet {
            self.history.push(self.active_applet);
            self.active_applet = applet;
        }
    }

    pub fn go_home(&mut self) {
        self.open_applet(ControlPanelApplet::Home);
    }

    pub fn go_back(&mut self) -> bool {
        let Some(prev) = self.history.pop() else {
            return false;
        };
        self.active_applet = prev;
        true
    }

    pub fn categories(&self) -> Vec<ControlPanelCategory> {
        vec![
            ControlPanelCategory {
                title: "System and Security",
                description: "View system information and computer performance",
                applets: vec![ControlPanelApplet::SystemProperties],
            },
            ControlPanelCategory {
                title: "Network and Internet",
                description: "View network status and adapter traffic",
                applets: vec![ControlPanelApplet::NetworkStatus],
            },
            ControlPanelCategory {
                title: "Appearance and Personalization",
                description: "Change wallpaper, theme, and folder options",
                applets: vec![
                    ControlPanelApplet::DisplayPersonalize,
                    ControlPanelApplet::FolderOptions,
                ],
            },
            ControlPanelCategory {
                title: "Hardware and Sound",
                description: "Adjust system volume and audio output",
                applets: vec![ControlPanelApplet::SoundVolume],
            },
            ControlPanelCategory {
                title: "Clock, Language, and Region",
                description: "Change date, time, and time zone",
                applets: vec![ControlPanelApplet::DateTime],
            },
            ControlPanelCategory {
                title: "Programs",
                description: "Uninstall installed applications",
                applets: vec![ControlPanelApplet::ProgramsFeatures],
            },
            ControlPanelCategory {
                title: "User Accounts",
                description: "Manage Darcy Reed (Administrator) account",
                applets: vec![ControlPanelApplet::UserAccounts],
            },
        ]
    }

    pub fn classic_applets(&self) -> &'static [ControlPanelApplet] {
        &ControlPanelApplet::ALL_APPLETS
    }

    pub fn set_wallpaper(&mut self, wallpaper: &str) {
        self.display.wallpaper = wallpaper.to_string();
    }

    pub fn set_theme(&mut self, theme: &str) {
        self.display.theme = theme.to_string();
    }

    pub fn set_volume(&mut self, volume_percent: u8) {
        self.sound.volume_percent = volume_percent.min(100);
        if self.sound.volume_percent > 0 {
            self.sound.muted = false;
        }
    }

    pub fn toggle_mute(&mut self) {
        self.sound.muted = !self.sound.muted;
    }

    pub fn record_network_packets(&mut self, tx_delta: u64, rx_delta: u64) {
        if self.network.connected {
            self.network.tx_packets = self.network.tx_packets.saturating_add(tx_delta);
            self.network.rx_packets = self.network.rx_packets.saturating_add(rx_delta);
        }
    }

    pub fn set_timezone(&mut self, tz: &str) {
        self.date_time.timezone = tz.to_string();
    }

    pub fn uninstall_program(&mut self, name: &str) -> bool {
        let before = self.installed_programs.len();
        self.installed_programs
            .retain(|p| !p.name.eq_ignore_ascii_case(name));
        self.installed_programs.len() < before
    }

    pub fn set_user_avatar(&mut self, avatar: &str) {
        self.user_account.avatar = avatar.to_string();
    }
}

// ============================================================================
// 5. 1:1 winver.exe About Windows Dialog (NT5.1/shell/shell32/about.c)
// ============================================================================

/// Exact `winver.exe` dialog width in pixels.
pub const WINVER_WIDTH: u32 = 414;
/// Exact `winver.exe` dialog height in pixels.
pub const WINVER_HEIGHT: u32 = 314;

/// 1:1 `winver.exe` About Windows dialog state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WinverAboutDialog {
    pub edition: WinEdition,
    pub licensed_to: String,
    pub ok_hovered: bool,
    pub ok_pressed: bool,
    pub closed: bool,
}

impl WinverAboutDialog {
    pub fn new(edition: WinEdition) -> Self {
        Self {
            edition,
            licensed_to: "Darcy Reed".to_string(),
            ok_hovered: false,
            ok_pressed: false,
            closed: false,
        }
    }

    pub fn window_title(&self) -> &'static str {
        "About Windows"
    }

    pub fn edition_wordmark(&self) -> &'static str {
        self.edition.wordmark()
    }

    pub fn version_line(&self) -> &'static str {
        self.edition.version_build_string()
    }

    pub fn copyright_line(&self) -> &'static str {
        self.edition.copyright_string()
    }

    pub fn license_line(&self) -> String {
        format!(
            "This product is licensed under the Microsoft Software License Terms to: {}",
            self.licensed_to
        )
    }

    pub fn ok_button_rect(&self) -> UiRect {
        UiRect::new(325, 279, 75, 23)
    }

    /// Handle a click at dialog-local `(x, y)`. Returns `true` if `OK` closed the dialog.
    pub fn handle_click(&mut self, x: i32, y: i32) -> bool {
        if self.ok_button_rect().contains(x, y) {
            self.closed = true;
            true
        } else {
            false
        }
    }
}

/// Render `WinverAboutDialog` into an exact `414x314` RGBA32 pixel buffer.
pub fn render_winver_rgba32(dialog: &WinverAboutDialog) -> Vec<u8> {
    let mut c = RgbaCanvas::new(WINVER_WIDTH, WINVER_HEIGHT);
    let bg = if dialog.edition.is_classic() {
        [0xD4, 0xD0, 0xC8, 0xFF]
    } else if dialog.edition == WinEdition::WinXp {
        [0xEC, 0xE9, 0xD8, 0xFF]
    } else {
        [0xF0, 0xF0, 0xF0, 0xFF]
    };
    c.fill_rect(0, 0, WINVER_WIDTH as i32, WINVER_HEIGHT as i32, bg);

    // Top branding banner (0..78 px)
    let banner_h = 78;
    match dialog.edition {
        WinEdition::Win95 | WinEdition::Win98 | WinEdition::Win2000 => {
            c.fill_gradient_h(
                0,
                0,
                WINVER_WIDTH as i32,
                banner_h,
                [0x00, 0x33, 0x66, 0xFF],
                [0x3A, 0x6E, 0xA5, 0xFF],
            );
        }
        WinEdition::WinXp => {
            c.fill_gradient_h(
                0,
                0,
                WINVER_WIDTH as i32,
                banner_h - 4,
                [0x00, 0x33, 0x99, 0xFF],
                [0x5A, 0x8F, 0xE6, 0xFF],
            );
            c.fill_rect(
                0,
                banner_h - 4,
                WINVER_WIDTH as i32,
                4,
                [0xE6, 0x7A, 0x1E, 0xFF],
            );
        }
        WinEdition::Win7 => {
            c.fill_gradient_v(
                0,
                0,
                WINVER_WIDTH as i32,
                banner_h,
                [0xE8, 0xF3, 0xFC, 0xFF],
                [0xC4, 0xDF, 0xF6, 0xFF],
            );
        }
        WinEdition::Win81 | WinEdition::Win10 | WinEdition::Win11 => {
            c.fill_rect(
                0,
                0,
                WINVER_WIDTH as i32,
                banner_h,
                [0xFF, 0xFF, 0xFF, 0xFF],
            );
        }
    }

    // Windows flag logo inside top banner
    c.draw_windows_flag(20, 20, 36, dialog.edition);

    // Edition wordmark in top banner
    let banner_text_color = if dialog.edition.is_classic() || dialog.edition == WinEdition::WinXp {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else if dialog.edition == WinEdition::Win7 {
        [0x0B, 0x42, 0x7A, 0xFF]
    } else {
        [0x00, 0x67, 0xC0, 0xFF]
    };
    c.draw_text(68, 32, dialog.edition_wordmark(), banner_text_color);

    // 1px divider below banner
    c.fill_rect(
        0,
        banner_h,
        WINVER_WIDTH as i32,
        1,
        [0xA0, 0xA0, 0xA0, 0xFF],
    );

    // Body text (NT5.1 about.c layout)
    let text_color = [0x1A, 0x1A, 0x1A, 0xFF];
    c.draw_text(22, 94, dialog.edition_wordmark(), text_color);
    c.draw_text(22, 112, dialog.version_line(), text_color);
    c.draw_text(22, 130, dialog.copyright_line(), text_color);

    let license = dialog.license_line();
    c.draw_text_wrapped(22, 162, 370, 14, &license, text_color);

    // Bottom separator above OK button
    c.fill_rect(14, 266, 386, 1, [0xC0, 0xC0, 0xC0, 0xFF]);

    // Bottom-right OK button
    c.draw_button(
        dialog.ok_button_rect(),
        "OK",
        dialog.edition,
        dialog.ok_pressed,
        true,
        true,
    );

    c.into_bytes()
}

// ============================================================================
// 6. 1:1 Folder Options Property Sheet (NT5.1/shell/shell32/fldrprop.cpp)
// ============================================================================

/// Exact `Folder Options` property sheet width in pixels.
pub const FOLDER_OPTIONS_WIDTH: u32 = 382;
/// Exact `Folder Options` property sheet height in pixels.
pub const FOLDER_OPTIONS_HEIGHT: u32 = 436;

/// Active tab of `Folder Options`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderOptionsTab {
    General,
    View,
    SearchOrFileTypes,
}

/// `Tasks` radio group on the `General` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TasksPaneMode {
    ShowCommonTasks,
    UseClassicFolders,
}

/// `Browse folders` radio group on the `General` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowseFoldersMode {
    OpenSameWindow,
    OpenSeparateWindow,
}

/// `Click items as follows` radio group on the `General` tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClickItemsMode {
    SingleClickToOpen,
    DoubleClickToOpen,
}

/// Complete settings payload for `Folder Options`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderOptionsSettings {
    pub tasks_mode: TasksPaneMode,
    pub browse_mode: BrowseFoldersMode,
    pub click_mode: ClickItemsMode,
    pub show_hidden_files: bool,
    pub hide_known_extensions: bool,
    pub launch_separate_process: bool,
    pub search_include_subfolders: bool,
    pub search_partial_matches: bool,
}

impl Default for FolderOptionsSettings {
    fn default() -> Self {
        Self {
            tasks_mode: TasksPaneMode::ShowCommonTasks,
            browse_mode: BrowseFoldersMode::OpenSameWindow,
            click_mode: ClickItemsMode::DoubleClickToOpen,
            show_hidden_files: false,
            hide_known_extensions: true,
            launch_separate_process: false,
            search_include_subfolders: true,
            search_partial_matches: true,
        }
    }
}

/// Result of clicking a control inside `FolderOptionsSheet`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderOptionsAction {
    None,
    TabChanged(FolderOptionsTab),
    SettingChanged,
    RestoredDefaults,
    Applied,
    Accepted,
    Cancelled,
}

/// Interactive 3-tab `Folder Options` property sheet with `OK` / `Cancel` / `Apply`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderOptionsSheet {
    pub edition: WinEdition,
    pub active_tab: FolderOptionsTab,
    pub committed: FolderOptionsSettings,
    pub draft: FolderOptionsSettings,
    pub dirty: bool,
    pub closed: bool,
}

impl FolderOptionsSheet {
    pub fn new(edition: WinEdition) -> Self {
        let defaults = FolderOptionsSettings::default();
        Self {
            edition,
            active_tab: FolderOptionsTab::General,
            committed: defaults.clone(),
            draft: defaults,
            dirty: false,
            closed: false,
        }
    }

    pub fn select_tab(&mut self, tab: FolderOptionsTab) {
        self.active_tab = tab;
    }

    pub fn set_tasks_mode(&mut self, mode: TasksPaneMode) {
        if self.draft.tasks_mode != mode {
            self.draft.tasks_mode = mode;
            self.dirty = self.draft != self.committed;
        }
    }

    pub fn set_browse_mode(&mut self, mode: BrowseFoldersMode) {
        if self.draft.browse_mode != mode {
            self.draft.browse_mode = mode;
            self.dirty = self.draft != self.committed;
        }
    }

    pub fn set_click_mode(&mut self, mode: ClickItemsMode) {
        if self.draft.click_mode != mode {
            self.draft.click_mode = mode;
            self.dirty = self.draft != self.committed;
        }
    }

    pub fn toggle_show_hidden_files(&mut self) {
        self.draft.show_hidden_files = !self.draft.show_hidden_files;
        self.dirty = self.draft != self.committed;
    }

    pub fn toggle_hide_known_extensions(&mut self) {
        self.draft.hide_known_extensions = !self.draft.hide_known_extensions;
        self.dirty = self.draft != self.committed;
    }

    pub fn toggle_launch_separate_process(&mut self) {
        self.draft.launch_separate_process = !self.draft.launch_separate_process;
        self.dirty = self.draft != self.committed;
    }

    pub fn toggle_search_include_subfolders(&mut self) {
        self.draft.search_include_subfolders = !self.draft.search_include_subfolders;
        self.dirty = self.draft != self.committed;
    }

    pub fn toggle_search_partial_matches(&mut self) {
        self.draft.search_partial_matches = !self.draft.search_partial_matches;
        self.dirty = self.draft != self.committed;
    }

    /// Restore defaults for all settings into `draft`.
    pub fn restore_defaults(&mut self) {
        self.draft = FolderOptionsSettings::default();
        self.dirty = self.draft != self.committed;
    }

    /// Commit `draft` into `committed` without closing the dialog.
    pub fn apply(&mut self) {
        self.committed = self.draft.clone();
        self.dirty = false;
    }

    /// Commit `draft` into `committed` and close the dialog.
    pub fn ok(&mut self) {
        self.committed = self.draft.clone();
        self.dirty = false;
        self.closed = true;
    }

    /// Discard `draft` (revert to `committed`) and close the dialog.
    pub fn cancel(&mut self) {
        self.draft = self.committed.clone();
        self.dirty = false;
        self.closed = true;
    }

    pub fn tab_rect(tab: FolderOptionsTab) -> UiRect {
        match tab {
            FolderOptionsTab::General => UiRect::new(10, 10, 74, 22),
            FolderOptionsTab::View => UiRect::new(84, 10, 66, 22),
            FolderOptionsTab::SearchOrFileTypes => UiRect::new(150, 10, 86, 22),
        }
    }

    pub fn restore_defaults_rect() -> UiRect {
        UiRect::new(244, 348, 114, 23)
    }

    pub fn ok_rect() -> UiRect {
        UiRect::new(136, 400, 75, 23)
    }

    pub fn cancel_rect() -> UiRect {
        UiRect::new(217, 400, 75, 23)
    }

    pub fn apply_rect() -> UiRect {
        UiRect::new(298, 400, 75, 23)
    }

    /// Hit-test a click at dialog-local `(x, y)` and mutate state accordingly.
    pub fn handle_click(&mut self, x: i32, y: i32) -> FolderOptionsAction {
        if Self::tab_rect(FolderOptionsTab::General).contains(x, y) {
            self.select_tab(FolderOptionsTab::General);
            return FolderOptionsAction::TabChanged(FolderOptionsTab::General);
        }
        if Self::tab_rect(FolderOptionsTab::View).contains(x, y) {
            self.select_tab(FolderOptionsTab::View);
            return FolderOptionsAction::TabChanged(FolderOptionsTab::View);
        }
        if Self::tab_rect(FolderOptionsTab::SearchOrFileTypes).contains(x, y) {
            self.select_tab(FolderOptionsTab::SearchOrFileTypes);
            return FolderOptionsAction::TabChanged(FolderOptionsTab::SearchOrFileTypes);
        }

        if Self::ok_rect().contains(x, y) {
            self.ok();
            return FolderOptionsAction::Accepted;
        }
        if Self::cancel_rect().contains(x, y) {
            self.cancel();
            return FolderOptionsAction::Cancelled;
        }
        if Self::apply_rect().contains(x, y) {
            if self.dirty {
                self.apply();
                return FolderOptionsAction::Applied;
            }
            return FolderOptionsAction::None;
        }
        if Self::restore_defaults_rect().contains(x, y) {
            self.restore_defaults();
            return FolderOptionsAction::RestoredDefaults;
        }

        match self.active_tab {
            FolderOptionsTab::General => {
                if UiRect::new(30, 66, 310, 18).contains(x, y) {
                    self.set_tasks_mode(TasksPaneMode::ShowCommonTasks);
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 88, 310, 18).contains(x, y) {
                    self.set_tasks_mode(TasksPaneMode::UseClassicFolders);
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 146, 310, 18).contains(x, y) {
                    self.set_browse_mode(BrowseFoldersMode::OpenSameWindow);
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 168, 310, 18).contains(x, y) {
                    self.set_browse_mode(BrowseFoldersMode::OpenSeparateWindow);
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 226, 310, 18).contains(x, y) {
                    self.set_click_mode(ClickItemsMode::SingleClickToOpen);
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 248, 310, 18).contains(x, y) {
                    self.set_click_mode(ClickItemsMode::DoubleClickToOpen);
                    return FolderOptionsAction::SettingChanged;
                }
            }
            FolderOptionsTab::View => {
                if UiRect::new(30, 74, 310, 18).contains(x, y) {
                    self.toggle_show_hidden_files();
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 102, 310, 18).contains(x, y) {
                    self.toggle_hide_known_extensions();
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 130, 310, 18).contains(x, y) {
                    self.toggle_launch_separate_process();
                    return FolderOptionsAction::SettingChanged;
                }
            }
            FolderOptionsTab::SearchOrFileTypes => {
                if UiRect::new(30, 74, 310, 18).contains(x, y) {
                    self.toggle_search_include_subfolders();
                    return FolderOptionsAction::SettingChanged;
                }
                if UiRect::new(30, 102, 310, 18).contains(x, y) {
                    self.toggle_search_partial_matches();
                    return FolderOptionsAction::SettingChanged;
                }
            }
        }

        FolderOptionsAction::None
    }
}

/// Render `FolderOptionsSheet` into an exact `382x436` RGBA32 pixel buffer.
pub fn render_folder_options_rgba32(sheet: &FolderOptionsSheet) -> Vec<u8> {
    let mut c = RgbaCanvas::new(FOLDER_OPTIONS_WIDTH, FOLDER_OPTIONS_HEIGHT);
    let dialog_bg = if sheet.edition.is_classic() {
        [0xD4, 0xD0, 0xC8, 0xFF]
    } else if sheet.edition == WinEdition::WinXp {
        [0xEC, 0xE9, 0xD8, 0xFF]
    } else {
        [0xF0, 0xF0, 0xF0, 0xFF]
    };
    let page_bg = if sheet.edition.is_classic() {
        [0xD4, 0xD0, 0xC8, 0xFF]
    } else {
        [0xFF, 0xFF, 0xFF, 0xFF]
    };
    c.fill_rect(
        0,
        0,
        FOLDER_OPTIONS_WIDTH as i32,
        FOLDER_OPTIONS_HEIGHT as i32,
        dialog_bg,
    );

    // Tab page frame
    let page_rect = UiRect::new(10, 32, 362, 356);
    c.fill_rect(page_rect.x, page_rect.y, page_rect.w, page_rect.h, page_bg);
    c.draw_rect_outline(page_rect, [0x91, 0x9B, 0x9C, 0xFF]);

    // 3-tab strip
    let third_label = sheet.edition.folder_options_third_tab_label();
    let tabs = [
        (FolderOptionsTab::General, "General"),
        (FolderOptionsTab::View, "View"),
        (FolderOptionsTab::SearchOrFileTypes, third_label),
    ];
    for (tab, label) in tabs {
        let r = FolderOptionsSheet::tab_rect(tab);
        let active = sheet.active_tab == tab;
        let fill = if active { page_bg } else { dialog_bg };
        c.fill_rect(r.x, r.y, r.w, r.h + if active { 1 } else { 0 }, fill);
        c.draw_rect_outline(r, [0x91, 0x9B, 0x9C, 0xFF]);
        if active {
            // Erase bottom border to merge with page body
            c.fill_rect(r.x + 1, r.y + r.h - 1, r.w - 2, 2, page_bg);
            if sheet.edition == WinEdition::WinXp {
                c.fill_rect(r.x + 1, r.y + 1, r.w - 2, 2, [0xE6, 0x8B, 0x2C, 0xFF]);
            }
        }
        c.draw_text(r.x + 8, r.y + 7, label, [0x1A, 0x1A, 0x1A, 0xFF]);
    }

    // Active tab contents
    match sheet.active_tab {
        FolderOptionsTab::General => {
            c.draw_group_box(UiRect::new(20, 46, 342, 72), "Tasks", sheet.edition, page_bg);
            c.draw_radio(
                32,
                68,
                sheet.draft.tasks_mode == TasksPaneMode::ShowCommonTasks,
                "Show common tasks in folders",
            );
            c.draw_radio(
                32,
                90,
                sheet.draft.tasks_mode == TasksPaneMode::UseClassicFolders,
                "Use Windows classic folders",
            );

            c.draw_group_box(
                UiRect::new(20, 126, 342, 72),
                "Browse folders",
                sheet.edition,
                page_bg,
            );
            c.draw_radio(
                32,
                148,
                sheet.draft.browse_mode == BrowseFoldersMode::OpenSameWindow,
                "Open each folder in the same window",
            );
            c.draw_radio(
                32,
                170,
                sheet.draft.browse_mode == BrowseFoldersMode::OpenSeparateWindow,
                "Open each folder in its own window",
            );

            c.draw_group_box(
                UiRect::new(20, 206, 342, 74),
                "Click items as follows",
                sheet.edition,
                page_bg,
            );
            c.draw_radio(
                32,
                228,
                sheet.draft.click_mode == ClickItemsMode::SingleClickToOpen,
                "Single-click to open an item",
            );
            c.draw_radio(
                32,
                250,
                sheet.draft.click_mode == ClickItemsMode::DoubleClickToOpen,
                "Double-click to open an item",
            );
        }
        FolderOptionsTab::View => {
            c.draw_group_box(
                UiRect::new(20, 48, 342, 286),
                "Advanced settings",
                sheet.edition,
                page_bg,
            );
            c.draw_checkbox(
                32,
                76,
                sheet.draft.show_hidden_files,
                "Show hidden files and folders",
            );
            c.draw_checkbox(
                32,
                104,
                sheet.draft.hide_known_extensions,
                "Hide extensions for known file types",
            );
            c.draw_checkbox(
                32,
                132,
                sheet.draft.launch_separate_process,
                "Launch folder windows in a separate process",
            );
        }
        FolderOptionsTab::SearchOrFileTypes => {
            c.draw_group_box(
                UiRect::new(20, 48, 342, 286),
                third_label,
                sheet.edition,
                page_bg,
            );
            c.draw_checkbox(
                32,
                76,
                sheet.draft.search_include_subfolders,
                "Include subfolders when searching",
            );
            c.draw_checkbox(
                32,
                104,
                sheet.draft.search_partial_matches,
                "Find partial matches",
            );
        }
    }

    // Restore Defaults button
    c.draw_button(
        FolderOptionsSheet::restore_defaults_rect(),
        "Restore Defaults",
        sheet.edition,
        false,
        false,
        true,
    );

    // Bottom OK / Cancel / Apply buttons
    c.draw_button(
        FolderOptionsSheet::ok_rect(),
        "OK",
        sheet.edition,
        false,
        true,
        true,
    );
    c.draw_button(
        FolderOptionsSheet::cancel_rect(),
        "Cancel",
        sheet.edition,
        false,
        false,
        true,
    );
    c.draw_button(
        FolderOptionsSheet::apply_rect(),
        "Apply",
        sheet.edition,
        false,
        false,
        sheet.dirty,
    );

    c.into_bytes()
}

// ============================================================================
// Self-Contained RGBA32 Software Rasterizer & 5x7 ASCII Font
// ============================================================================

struct RgbaCanvas {
    w: u32,
    h: u32,
    buf: Vec<u8>,
}

impl RgbaCanvas {
    fn new(w: u32, h: u32) -> Self {
        Self {
            w,
            h,
            buf: vec![0u8; (w as usize) * (h as usize) * 4],
        }
    }

    fn into_bytes(self) -> Vec<u8> {
        self.buf
    }

    fn put_px(&mut self, x: i32, y: i32, rgba: [u8; 4]) {
        if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
            return;
        }
        let idx = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        self.buf[idx..idx + 4].copy_from_slice(&rgba);
    }

    fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let x0 = x.max(0);
        let y0 = y.max(0);
        let x1 = (x + w).min(self.w as i32);
        let y1 = (y + h).min(self.h as i32);
        for py in y0..y1 {
            for px in x0..x1 {
                self.put_px(px, py, rgba);
            }
        }
    }

    fn fill_gradient_h(&mut self, x: i32, y: i32, w: i32, h: i32, left: [u8; 4], right: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let denom = (w - 1).max(1) as u32;
        for dx in 0..w {
            let t = dx as u32;
            let c = [
                ((left[0] as u32 * (denom - t) + right[0] as u32 * t) / denom) as u8,
                ((left[1] as u32 * (denom - t) + right[1] as u32 * t) / denom) as u8,
                ((left[2] as u32 * (denom - t) + right[2] as u32 * t) / denom) as u8,
                0xFF,
            ];
            for dy in 0..h {
                self.put_px(x + dx, y + dy, c);
            }
        }
    }

    fn fill_gradient_v(&mut self, x: i32, y: i32, w: i32, h: i32, top: [u8; 4], bottom: [u8; 4]) {
        if w <= 0 || h <= 0 {
            return;
        }
        let denom = (h - 1).max(1) as u32;
        for dy in 0..h {
            let t = dy as u32;
            let c = [
                ((top[0] as u32 * (denom - t) + bottom[0] as u32 * t) / denom) as u8,
                ((top[1] as u32 * (denom - t) + bottom[1] as u32 * t) / denom) as u8,
                ((top[2] as u32 * (denom - t) + bottom[2] as u32 * t) / denom) as u8,
                0xFF,
            ];
            for dx in 0..w {
                self.put_px(x + dx, y + dy, c);
            }
        }
    }

    fn draw_rect_outline(&mut self, r: UiRect, rgba: [u8; 4]) {
        self.fill_rect(r.x, r.y, r.w, 1, rgba);
        self.fill_rect(r.x, r.y + r.h - 1, r.w, 1, rgba);
        self.fill_rect(r.x, r.y, 1, r.h, rgba);
        self.fill_rect(r.x + r.w - 1, r.y, 1, r.h, rgba);
    }

    fn draw_windows_flag(&mut self, x: i32, y: i32, size: i32, edition: WinEdition) {
        let gap = 2;
        let half = (size - gap) / 2;
        let (tl, tr, bl, br) = if edition.is_modern() {
            let blue = [0x00, 0x78, 0xD4, 0xFF];
            (blue, blue, blue, blue)
        } else {
            (
                [0xF2, 0x50, 0x22, 0xFF],
                [0x7F, 0xBA, 0x00, 0xFF],
                [0x00, 0xA4, 0xEF, 0xFF],
                [0xFF, 0xB9, 0x00, 0xFF],
            )
        };
        self.fill_rect(x, y, half, half, tl);
        self.fill_rect(x + half + gap, y, half, half, tr);
        self.fill_rect(x, y + half + gap, half, half, bl);
        self.fill_rect(x + half + gap, y + half + gap, half, half, br);
    }

    fn draw_group_box(&mut self, r: UiRect, title: &str, edition: WinEdition, bg: [u8; 4]) {
        let border = if edition.is_classic() {
            [0x80, 0x80, 0x80, 0xFF]
        } else {
            [0xD0, 0xD0, 0xBF, 0xFF]
        };
        let box_rect = UiRect::new(r.x, r.y + 4, r.w, r.h - 4);
        self.draw_rect_outline(box_rect, border);
        let text_w = (title.len() as i32) * 6 + 6;
        self.fill_rect(r.x + 8, r.y, text_w, 10, bg);
        let title_col = if edition == WinEdition::WinXp || edition.is_aero() {
            [0x00, 0x46, 0xD5, 0xFF]
        } else {
            [0x1A, 0x1A, 0x1A, 0xFF]
        };
        self.draw_text(r.x + 11, r.y + 1, title, title_col);
    }

    fn draw_radio(&mut self, x: i32, y: i32, selected: bool, label: &str) {
        let r = UiRect::new(x, y, 12, 12);
        self.fill_rect(r.x + 1, r.y + 1, 10, 10, [0xFF, 0xFF, 0xFF, 0xFF]);
        self.draw_rect_outline(r, [0x1C, 0x51, 0x80, 0xFF]);
        if selected {
            self.fill_rect(r.x + 4, r.y + 4, 4, 4, [0x1F, 0x8F, 0x2F, 0xFF]);
        }
        self.draw_text(x + 18, y + 2, label, [0x1A, 0x1A, 0x1A, 0xFF]);
    }

    fn draw_checkbox(&mut self, x: i32, y: i32, checked: bool, label: &str) {
        let r = UiRect::new(x, y, 12, 12);
        self.fill_rect(r.x + 1, r.y + 1, 10, 10, [0xFF, 0xFF, 0xFF, 0xFF]);
        self.draw_rect_outline(r, [0x1C, 0x51, 0x80, 0xFF]);
        if checked {
            self.fill_rect(r.x + 3, r.y + 3, 6, 6, [0x1F, 0x8F, 0x2F, 0xFF]);
        }
        self.draw_text(x + 18, y + 2, label, [0x1A, 0x1A, 0x1A, 0xFF]);
    }

    fn draw_button(
        &mut self,
        r: UiRect,
        label: &str,
        edition: WinEdition,
        pressed: bool,
        is_default: bool,
        enabled: bool,
    ) {
        let face = if edition.is_classic() {
            [0xD4, 0xD0, 0xC8, 0xFF]
        } else if pressed {
            [0xDC, 0xE6, 0xF4, 0xFF]
        } else {
            [0xF3, 0xF3, 0xF3, 0xFF]
        };
        self.fill_rect(r.x, r.y, r.w, r.h, face);
        let border = if is_default && enabled {
            [0x00, 0x54, 0xE3, 0xFF]
        } else {
            [0x70, 0x70, 0x70, 0xFF]
        };
        self.draw_rect_outline(r, border);
        let text_col = if enabled {
            [0x1A, 0x1A, 0x1A, 0xFF]
        } else {
            [0x88, 0x88, 0x88, 0xFF]
        };
        let text_w = (label.len() as i32) * 6;
        let tx = r.x + ((r.w - text_w) / 2).max(3);
        let ty = r.y + ((r.h - 7) / 2).max(2);
        self.draw_text(tx, ty, label, text_col);
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, rgba: [u8; 4]) {
        let mut cx = x;
        for ch in text.chars() {
            let glyph = glyph_5x7(ch);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if (bits >> (4 - col)) & 1 != 0 {
                        self.put_px(cx + col, y + row as i32, rgba);
                    }
                }
            }
            cx += 6;
        }
    }

    fn draw_text_wrapped(
        &mut self,
        x: i32,
        y: i32,
        max_w: i32,
        line_h: i32,
        text: &str,
        rgba: [u8; 4],
    ) {
        let max_chars = (max_w / 6).max(1) as usize;
        let mut cy = y;
        let mut line = String::new();
        for word in text.split_whitespace() {
            let extra = if line.is_empty() { 0 } else { 1 };
            if line.len() + extra + word.len() > max_chars && !line.is_empty() {
                self.draw_text(x, cy, &line, rgba);
                cy += line_h;
                line.clear();
            }
            if !line.is_empty() {
                line.push(' ');
            }
            line.push_str(word);
        }
        if !line.is_empty() {
            self.draw_text(x, cy, &line, rgba);
        }
    }
}

/// Compact 5x7 ASCII bitmap glyph lookup (uppercase/lowercase/digits/punctuation).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        _ => [0x0E, 0x11, 0x02, 0x04, 0x04, 0x00, 0x04],
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tooltip_500ms_initial_delay_and_autopop() {
        let mut tt = TooltipDelayController::new();
        tt.on_hover("start_orb", TooltipTargetKind::StartButton, "Start", 10, 700);
        tt.tick(100.0);
        assert!(tt.visible_tooltip().is_none(), "must not show at 100ms");
        tt.tick(399.0);
        assert!(tt.visible_tooltip().is_none(), "must not show at 499ms");
        tt.tick(1.0);
        let vis = tt.visible_tooltip().expect("must show at 500ms");
        assert_eq!(vis.text, "Start");
        assert_eq!(vis.kind, TooltipTargetKind::StartButton);

        // Auto-hides at 5000ms
        tt.tick(4999.0);
        assert!(tt.visible_tooltip().is_some());
        tt.tick(1.0);
        assert!(tt.visible_tooltip().is_none(), "must autopop at 5000ms");
    }

    #[test]
    fn tooltip_leave_cancels_immediately_and_reshow_uses_100ms() {
        let mut tt = TooltipDelayController::new();
        tt.on_hover("btn_min", TooltipTargetKind::CaptionButton, "Minimize", 100, 10);
        tt.tick(250.0);
        tt.on_leave();
        assert!(tt.visible_tooltip().is_none());
        assert_eq!(tt.elapsed_ms(), 0.0);

        // Show first tooltip, then move directly to another target -> 100ms reshow
        tt.on_hover("tray_vol", TooltipTargetKind::TrayIcon, "Volume", 1200, 700);
        tt.tick(500.0);
        assert!(tt.is_visible());
        tt.on_hover("tray_net", TooltipTargetKind::TrayIcon, "Network", 1220, 700);
        tt.tick(50.0);
        assert!(!tt.is_visible());
        tt.tick(50.0);
        assert_eq!(tt.visible_tooltip().unwrap().text, "Network");
    }

    #[test]
    fn explorer_navigation_history_up_and_address_bar() {
        let mut ex = Nt51FileExplorer::new();
        assert_eq!(ex.current_path, "C:\\Users\\Darcy Reed");

        assert!(ex.navigate("C:\\Windows\\System32"));
        assert_eq!(ex.current_path, "C:\\Windows\\System32");
        assert!(ex.go_back());
        assert_eq!(ex.current_path, "C:\\Users\\Darcy Reed");
        assert!(ex.go_forward());
        assert_eq!(ex.current_path, "C:\\Windows\\System32");

        assert!(ex.go_up());
        assert_eq!(ex.current_path, "C:\\Windows");
        assert!(ex.go_up());
        assert_eq!(ex.current_path, "C:\\");
        assert!(ex.go_up());
        assert_eq!(ex.current_path, "Computer");

        ex.set_address_bar_input("c:/program files");
        assert!(ex.commit_address_bar());
        assert_eq!(ex.current_path, "C:\\Program Files");
    }

    #[test]
    fn explorer_file_ops_double_click_search_and_status_bar() {
        let mut ex = Nt51FileExplorer::new();
        assert!(ex.navigate("C:\\Users\\Darcy Reed\\Documents"));

        // Create folder and file
        assert!(ex.create_folder("Projects").is_ok());
        assert!(ex.create_file("todo.txt", "Ship Wave 312").is_ok());

        // Double-click text file opens in Notepad
        let act = ex.double_click_item("todo.txt");
        assert_eq!(
            act,
            ExplorerOpenAction::OpenInNotepad(
                "C:\\Users\\Darcy Reed\\Documents\\todo.txt".to_string(),
                "Ship Wave 312".to_string(),
            )
        );

        // Select and rename
        ex.select_item("todo.txt", false);
        assert!(ex.status_bar_text().contains("1 item selected"));
        assert!(ex.rename_selected("plan.txt").is_ok());

        // Copy and paste
        assert_eq!(ex.copy_selected(), 1);
        assert_eq!(ex.paste(), 1);
        assert!(ex.current_entries().iter().any(|e| e.name == "plan - Copy (2).txt"));

        // Cut and paste into Projects folder
        ex.select_item("plan - Copy (2).txt", false);
        assert_eq!(ex.cut_selected(), 1);
        assert_eq!(
            ex.double_click_item("Projects"),
            ExplorerOpenAction::EnteredFolder("C:\\Users\\Darcy Reed\\Documents\\Projects".to_string())
        );
        assert_eq!(ex.paste(), 1);
        assert_eq!(ex.status_bar_text(), "1 item");

        // Delete moves to Recycle Bin
        ex.select_item("plan - Copy (2).txt", false);
        assert_eq!(ex.delete_selected(), 1);
        assert!(ex.navigate("Recycle Bin"));
        assert!(ex.current_entries().iter().any(|e| e.name == "plan - Copy (2).txt"));

        // Double-click .exe launches exe
        assert!(ex.navigate("C:\\Windows\\System32"));
        ex.search_filter("notepad");
        let filtered = ex.current_entries();
        assert_eq!(filtered.len(), 1);
        assert_eq!(
            ex.double_click_item("notepad.exe"),
            ExplorerOpenAction::LaunchExe("notepad.exe".to_string())
        );
    }

    #[test]
    fn internet_explorer_tabs_history_links_and_html_parser() {
        let mut ie = Nt51InternetExplorer::new();
        assert_eq!(ie.current_tab().url, "http://msn.com");
        assert_eq!(ie.current_tab().title, "MSN.com");

        ie.navigate("https://vibeos.fracit.al");
        assert_eq!(ie.current_tab().title, "vibeOS");
        assert!(ie.go_back());
        assert_eq!(ie.current_tab().url, "http://msn.com");
        assert!(ie.go_forward());
        assert_eq!(ie.current_tab().url, "https://vibeos.fracit.al");

        // Click a rendered link block
        let link_idx = ie
            .current_tab()
            .dom_blocks
            .iter()
            .position(|b| matches!(b, IeDomBlock::Link { href, .. } if href == "http://google.com"))
            .expect("vibeOS page should link to Google");
        assert_eq!(ie.click_link(link_idx).as_deref(), Some("http://google.com"));

        // Tabs and favorites
        let tab2 = ie.new_tab();
        assert_eq!(tab2, 1);
        assert_eq!(ie.current_tab().url, "about:tabs");
        ie.load_fetched_html(
            "https://example.test/page",
            "<html><head><title>Test &amp; Demo</title><style>body{color:red}</style></head>\
             <body><script>alert('xss')</script><h1>Hello</h1><p>World</p><hr>\
             <a href=\"http://msn.com\">Go MSN</a><input name=\"u\" placeholder=\"User\"></body></html>",
        );
        assert_eq!(ie.current_tab().title, "Test & Demo");
        let blocks = &ie.current_tab().dom_blocks;
        assert!(blocks.contains(&IeDomBlock::Heading {
            level: 1,
            text: "Hello".to_string(),
        }));
        assert!(blocks.contains(&IeDomBlock::Paragraph("World".to_string())));
        assert!(blocks.contains(&IeDomBlock::HorizontalRule));
        assert!(blocks.iter().all(|b| !format!("{:?}", b).contains("alert")));
        assert!(ie.add_favorite());
        assert!(ie.close_tab(1));
        assert_eq!(ie.tabs.len(), 1);
    }

    #[test]
    fn control_panel_all_8_applets_and_views() {
        let mut cp = Nt51ControlPanel::new(WinEdition::Win7);
        assert_eq!(cp.view_mode, ControlPanelViewMode::Category);
        assert!(!cp.categories().is_empty());
        cp.set_view_mode(ControlPanelViewMode::ClassicSmallIcons);
        assert_eq!(cp.classic_applets().len(), 8);

        for applet in ControlPanelApplet::ALL_APPLETS {
            cp.open_applet(applet);
            assert_eq!(cp.active_applet, applet);
        }

        assert_eq!(cp.system.registered_owner, "Darcy Reed");
        assert_eq!(cp.network.adapter_name, "vibeDOS Virtual Ethernet Adapter");
        assert_eq!(cp.network.ipv4_address, "10.0.2.15");
        cp.record_network_packets(10, 20);
        assert_eq!(cp.network.tx_packets, 152);
        assert_eq!(cp.network.rx_packets, 309);

        cp.set_wallpaper("Harmony");
        cp.set_theme("Windows 7 Aero");
        assert_eq!(cp.display.wallpaper, "Harmony");

        cp.set_volume(42);
        assert_eq!(cp.sound.volume_percent, 42);
        cp.toggle_mute();
        assert!(cp.sound.muted);

        cp.set_timezone("UTC");
        assert!(cp.date_time.formatted_clock().contains("UTC"));

        assert!(cp.uninstall_program("Windows Media Player"));
        assert!(!cp.uninstall_program("Windows Media Player"));

        assert_eq!(cp.user_account.username, "Darcy Reed");
        assert_eq!(cp.user_account.account_type, "Administrator");
        cp.set_user_avatar("guitar");
        assert_eq!(cp.user_account.avatar, "guitar");
    }

    #[test]
    fn winver_all_editions_strings_and_rgba32_render() {
        for edition in WinEdition::ALL {
            let mut dlg = WinverAboutDialog::new(edition);
            assert_eq!(dlg.window_title(), "About Windows");
            assert!(dlg.license_line().contains("Darcy Reed"));
            let pixels = render_winver_rgba32(&dlg);
            assert_eq!(
                pixels.len(),
                (WINVER_WIDTH * WINVER_HEIGHT * 4) as usize
            );
            // Click OK button
            let ok = dlg.ok_button_rect();
            assert!(dlg.handle_click(ok.x + 5, ok.y + 5));
            assert!(dlg.closed);
        }

        assert_eq!(
            WinEdition::WinXp.version_build_string(),
            "Version 5.1 (Build 2600.xpsp_sp3_gdr)"
        );
        assert_eq!(
            WinEdition::Win7.version_build_string(),
            "Version 6.1 (Build 7601: Service Pack 1)"
        );
        assert_eq!(
            WinEdition::Win10.version_build_string(),
            "Version 10.0 (OS Build 19045)"
        );
        assert_eq!(
            WinEdition::Win11.version_build_string(),
            "Version 23H2 (OS Build 22631)"
        );
    }

    #[test]
    fn folder_options_tabs_radios_apply_cancel_and_render() {
        let mut sheet = FolderOptionsSheet::new(WinEdition::WinXp);
        assert_eq!(sheet.active_tab, FolderOptionsTab::General);
        assert_eq!(sheet.draft.click_mode, ClickItemsMode::DoubleClickToOpen);
        assert!(!sheet.dirty);

        // Switch click mode to single-click, then Apply
        sheet.set_click_mode(ClickItemsMode::SingleClickToOpen);
        assert!(sheet.dirty);
        sheet.apply();
        assert!(!sheet.dirty);
        assert_eq!(
            sheet.committed.click_mode,
            ClickItemsMode::SingleClickToOpen
        );

        // Switch to View tab via click, toggle checkbox, then Cancel reverts draft
        let view_tab = FolderOptionsSheet::tab_rect(FolderOptionsTab::View);
        assert_eq!(
            sheet.handle_click(view_tab.x + 5, view_tab.y + 5),
            FolderOptionsAction::TabChanged(FolderOptionsTab::View)
        );
        sheet.toggle_show_hidden_files();
        assert!(sheet.draft.show_hidden_files);
        assert!(sheet.dirty);

        let pixels = render_folder_options_rgba32(&sheet);
        assert_eq!(
            pixels.len(),
            (FOLDER_OPTIONS_WIDTH * FOLDER_OPTIONS_HEIGHT * 4) as usize
        );

        let cancel = FolderOptionsSheet::cancel_rect();
        assert_eq!(
            sheet.handle_click(cancel.x + 5, cancel.y + 5),
            FolderOptionsAction::Cancelled
        );
        assert!(sheet.closed);
        assert!(!sheet.draft.show_hidden_files);
        assert_eq!(
            sheet.committed.click_mode,
            ClickItemsMode::SingleClickToOpen
        );
    }
}
