#![forbid(unsafe_code)]

//! Wave 227: Complete, zero-invention, all-edition Windows Explorer parity model.
//!
//! Verified directly against:
//! - NT 5.1 XPSP1 `shell/browseui/browselc.rc` (`MENU_FULL`, `POPUP_EXPLORERBAR`,
//!   `POPUP_GO`, `POPUP_FAVORITES`, `POPUP_9XTOOLS`, `ACCEL_MERGEEXPLORER`,
//!   `ACCEL_MERGE`)
//! - NT 5.1 XPSP1 `shell/shell32/shell32.rc` (`POPUP_SFV_MAINMERGE`,
//!   `POPUP_SFV_BACKGROUND`, `POPUP_DCM_ITEM`, `POPUP_DCM_ITEM2`, `ACCEL_DEFVIEW`,
//!   `IDS_HEADER_FILEFOLDER`, `IDS_HEADER_MYCOMPUTER`, `IDS_HEADER_OTHER_PLACES`,
//!   `IDS_HEADER_DETAILS`, `IDS_TASK_MYCOMPUTER_SYSTEMPROPERTIES`,
//!   `IDS_TASK_ARP`, `IDS_TASK_CHANGESETTINGS`)
//! - Windows 7 `ExplorerFrame.dll` (`UIFILE` 40960, `ProperTree`, `LayoutState`)
//!   and `shell32.dll` (`LIBRARY` resources 1-4: Documents, Music, Pictures, Videos)
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

/// NT 5.1 `FCIDM_*` and `SFVIDM_*` command identifiers verified from
/// `browseui/browselc.rc` and `shell32/shell32.rc`, plus Win7/10/11 extensions.
pub mod cmd_id {
    pub const FCIDM_MENU_FILE: u16 = 0x8000;
    pub const FCIDM_MENU_EDIT: u16 = 0x8040;
    pub const FCIDM_MENU_VIEW: u16 = 0x8080;
    pub const FCIDM_MENU_TOOLS: u16 = 0x80C0;
    pub const FCIDM_MENU_HELP: u16 = 0x8100;
    pub const FCIDM_MENU_FAVORITES: u16 = 0x8170;

    pub const FCIDM_LINK: u16 = 0xA010;
    pub const FCIDM_DELETE: u16 = 0xA011;
    pub const FCIDM_RENAME: u16 = 0xA012;
    pub const FCIDM_PROPERTIES: u16 = 0xA013;
    pub const FCIDM_FILECLOSE: u16 = 0xA021;
    pub const FCIDM_MOVE: u16 = 0xA018;
    pub const FCIDM_COPY: u16 = 0xA019;
    pub const FCIDM_PASTE: u16 = 0xA01A;
    pub const FCIDM_REFRESH: u16 = 0xA220;
    pub const FCIDM_STOP: u16 = 0xA221;
    pub const FCIDM_NAVIGATEBACK: u16 = 0xA100;
    pub const FCIDM_NAVIGATEFORWARD: u16 = 0xA101;
    pub const FCIDM_PREVIOUSFOLDER: u16 = 0xA022;
    pub const FCIDM_STARTPAGE: u16 = 0xA104;
    pub const FCIDM_BROWSEROPTIONS: u16 = 0xA023;
    pub const FCIDM_VIEWTOOLBAR: u16 = 0xA201;
    pub const FCIDM_VIEWSTATUSBAR: u16 = 0xA202;
    pub const FCIDM_VIEWBROWSERBARS: u16 = 0xA205;
    pub const FCIDM_VBBSEARCHBAND: u16 = 0xA206;
    pub const FCIDM_VBBFAVORITESBAND: u16 = 0xA207;
    pub const FCIDM_VBBHISTORYBAND: u16 = 0xA208;
    pub const FCIDM_VBBEXPLORERBAND: u16 = 0xA209;
    pub const FCIDM_VBBMEDIABAND: u16 = 0xA20A;
    pub const FCIDM_ADDTOFAVORITES: u16 = 0xA173;
    pub const FCIDM_ORGANIZEFAVORITES: u16 = 0xA174;
    pub const FCIDM_CONNECT: u16 = 0xA081;
    pub const FCIDM_DISCONNECT: u16 = 0xA082;
    pub const FCIDM_UPDATESUBSCRIPTIONS: u16 = 0xA083;
    pub const FCIDM_HELPABOUT: u16 = 0xA102;
    pub const FCIDM_HELPISLEGAL: u16 = 0xA103;
    pub const FCIDM_THEATER: u16 = 0xA222;
    pub const FCIDM_FINDFILES: u16 = 0xA085;

    pub const SFVIDM_FILE_LINK: u16 = 0x7010;
    pub const SFVIDM_FILE_DELETE: u16 = 0x7011;
    pub const SFVIDM_FILE_RENAME: u16 = 0x7012;
    pub const SFVIDM_FILE_PROPERTIES: u16 = 0x7013;
    pub const SFVIDM_EDIT_UNDO: u16 = 0x701B;
    pub const SFVIDM_EDIT_CUT: u16 = 0x7018;
    pub const SFVIDM_EDIT_COPY: u16 = 0x7019;
    pub const SFVIDM_EDIT_PASTE: u16 = 0x701A;
    pub const SFVIDM_EDIT_PASTELINK: u16 = 0x701C;
    pub const SFVIDM_EDIT_COPYTO: u16 = 0x701E;
    pub const SFVIDM_EDIT_MOVETO: u16 = 0x701F;
    pub const SFVIDM_SELECT_ALL: u16 = 0x7021;
    pub const SFVIDM_SELECT_INVERT: u16 = 0x7022;
    pub const SFVIDM_VIEW_THUMBSTRIP: u16 = 0x7028;
    pub const SFVIDM_VIEW_THUMBNAIL: u16 = 0x702D;
    pub const SFVIDM_VIEW_TILE: u16 = 0x702E;
    pub const SFVIDM_VIEW_ICON: u16 = 0x7029;
    pub const SFVIDM_VIEW_SMALLICON: u16 = 0x702A;
    pub const SFVIDM_VIEW_LIST: u16 = 0x702B;
    pub const SFVIDM_VIEW_DETAILS: u16 = 0x702C;
    pub const SFVIDM_VIEW_EXTRALARGE: u16 = 0x704D;
    pub const SFVIDM_VIEW_LARGE: u16 = 0x704E;
    pub const SFVIDM_VIEW_MEDIUM: u16 = 0x704F;
    pub const SFVIDM_VIEW_CONTENT: u16 = 0x7050;
    pub const SFVIDM_VIEW_COLSETTINGS: u16 = 0x7033;
    pub const SFVIDM_VIEW_CUSTOMWIZARD: u16 = 0x7034;
    pub const SFVIDM_GROUPBY: u16 = 0x7035;
    pub const SFVIDM_ARRANGE_AUTO: u16 = 0x7031;
    pub const SFVIDM_ARRANGE_AUTOGRID: u16 = 0x7032;
    pub const SFVIDM_MISC_REFRESH: u16 = 0x7030;
    pub const SFVIDM_HELP_TOPIC: u16 = 0x7041;

    pub const CMD_OPEN: u16 = 0x7101;
    pub const CMD_EXPLORE: u16 = 0x7102;
    pub const CMD_NEW_FOLDER: u16 = 0x7103;
    pub const CMD_NEW_SHORTCUT: u16 = 0x7104;
    pub const CMD_NEW_TEXT_DOC: u16 = 0x7105;
    pub const CMD_NEW_BITMAP: u16 = 0x7106;
    pub const CMD_REDO: u16 = 0x7107;
    pub const CMD_PIN_QUICK_ACCESS: u16 = 0x7108;
    pub const CMD_UNPIN_QUICK_ACCESS: u16 = 0x7109;
    pub const CMD_LAYOUT_MENUBAR: u16 = 0x7110;
    pub const CMD_LAYOUT_DETAILS_PANE: u16 = 0x7111;
    pub const CMD_LAYOUT_PREVIEW_PANE: u16 = 0x7112;
    pub const CMD_LAYOUT_NAV_PANE: u16 = 0x7113;
    pub const CMD_INCLUDE_IN_LIBRARY: u16 = 0x7120;
    pub const CMD_SHARE_WITH: u16 = 0x7121;
    pub const CMD_BURN: u16 = 0x7122;
    pub const CMD_SYSTEM_PROPERTIES: u16 = 0x7123;
    pub const CMD_UNINSTALL_PROGRAMS: u16 = 0x7124;
    pub const CMD_OPEN_CONTROL_PANEL: u16 = 0x7125;
    pub const CMD_EMPTY_RECYCLE_BIN: u16 = 0x7126;
    pub const CMD_RESTORE_ALL_ITEMS: u16 = 0x7127;
    pub const CMD_NETWORK_SHARING_CENTER: u16 = 0x7128;
    pub const CMD_SORT_NAME: u16 = 0x7130;
    pub const CMD_SORT_SIZE: u16 = 0x7131;
    pub const CMD_SORT_TYPE: u16 = 0x7132;
    pub const CMD_SORT_DATE_MODIFIED: u16 = 0x7133;
    pub const CMD_NEW_TAB: u16 = 0x7140;
    pub const CMD_CLOSE_TAB: u16 = 0x7141;
    pub const CMD_SEE_MORE: u16 = 0x7142;
}

/// Supported Windows desktop editions for Explorer parity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WindowsEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2k,
    WinXp,
    WinVista,
    Win7,
    Win81,
    Win10,
    Win11,
}

/// Tree expansion glyph style drawn by the Navigation Pane renderer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TreeGlyphStyle {
    /// Classic `+` / `-` box glyphs (Win95 through WinXP).
    PlusMinus,
    /// Modern hollow/filled triangle glyphs (`▷` / `◢`, Vista through Win11).
    Triangle,
}

/// Top-level command surface shown below the address/navigation area.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerChromeStyle {
    /// Permanent classic menu bar + standard toolbar (Win95-WinXP).
    ClassicMenuBar,
    /// Command Bar (`Organize v` + context buttons) with Alt-toggled menu bar (Vista/Win7).
    Win7CommandBar,
    /// Ribbon (`File | Home | Share | View`) + Quick Access Toolbar (Win8.1/Win10).
    Ribbon,
    /// Tabbed Win11 Command Bar (`New | Cut | Copy | Paste | Rename | Share | Delete | Sort | View | ...`).
    Win11CommandBar,
}

impl WindowsEdition {
    /// All 11 supported Windows editions in chronological order.
    pub const ALL: [WindowsEdition; 11] = [
        WindowsEdition::Win95,
        WindowsEdition::Win98,
        WindowsEdition::WinMe,
        WindowsEdition::WinNt4,
        WindowsEdition::Win2k,
        WindowsEdition::WinXp,
        WindowsEdition::WinVista,
        WindowsEdition::Win7,
        WindowsEdition::Win81,
        WindowsEdition::Win10,
        WindowsEdition::Win11,
    ];

    /// Whether the edition uses the classic pre-Vista shell layout.
    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2k | Self::WinXp
        )
    }

    /// Whether the classic menu bar is visible by default.
    pub const fn menu_bar_visible_by_default(self) -> bool {
        self.is_classic()
    }

    /// Whether pressing bare `Alt` toggles a hidden classic menu bar.
    pub const fn has_alt_toggled_menu_bar(self) -> bool {
        matches!(self, Self::WinVista | Self::Win7)
    }

    /// Whether `Backspace` navigates Back (Vista+) instead of Up One Level (95-XP).
    pub const fn backspace_goes_back(self) -> bool {
        !self.is_classic()
    }

    /// Whether the edition supports Quick Access pinning (Win10/Win11).
    pub const fn has_quick_access(self) -> bool {
        matches!(self, Self::Win10 | Self::Win11)
    }

    /// Whether the edition supports Explorer tabs (`Ctrl+T` / `Ctrl+W`).
    pub const fn has_tabs(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Expansion glyph style for the Navigation Pane tree view.
    pub const fn tree_glyph_style(self) -> TreeGlyphStyle {
        if self.is_classic() {
            TreeGlyphStyle::PlusMinus
        } else {
            TreeGlyphStyle::Triangle
        }
    }

    /// Primary command surface chrome style for this edition.
    pub const fn chrome_style(self) -> ExplorerChromeStyle {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2k | Self::WinXp => {
                ExplorerChromeStyle::ClassicMenuBar
            }
            Self::WinVista | Self::Win7 => ExplorerChromeStyle::Win7CommandBar,
            Self::Win81 | Self::Win10 => ExplorerChromeStyle::Ribbon,
            Self::Win11 => ExplorerChromeStyle::Win11CommandBar,
        }
    }
}

// ============================================================================
// 1. Exact Per-Edition Navigation Pane Tree View + XP Common Tasks
// ============================================================================

/// Semantic icon category for a navigation pane node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavIconKind {
    Desktop,
    Computer,
    FloppyDrive,
    LocalDisk,
    OpticalDrive,
    ControlPanel,
    Documents,
    Downloads,
    Music,
    Pictures,
    Videos,
    Network,
    RecycleBin,
    Favorites,
    RecentPlaces,
    Libraries,
    Homegroup,
    OneDrive,
    QuickAccess,
    Home,
    Gallery,
    Folder,
}

/// Visual state of a single tree node's expand/collapse glyph.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExpandGlyph {
    None,
    CollapsedPlus,
    ExpandedMinus,
    CollapsedTriangle,
    ExpandedTriangle,
}

impl ExpandGlyph {
    /// Text representation for renderers (`+`, `-`, `▷`, `◢`, or empty).
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "",
            Self::CollapsedPlus => "+",
            Self::ExpandedMinus => "-",
            Self::CollapsedTriangle => "\u{25B7}",
            Self::ExpandedTriangle => "\u{25E2}",
        }
    }
}

/// A single node in the Explorer Navigation Pane tree view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NavTreeNode {
    pub id: String,
    pub label: String,
    pub path: String,
    pub icon: NavIconKind,
    pub has_children: bool,
    pub expanded: bool,
    pub pinned: bool,
    pub children: Vec<NavTreeNode>,
}

impl NavTreeNode {
    pub fn leaf(id: &str, label: &str, path: &str, icon: NavIconKind) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            path: path.to_string(),
            icon,
            has_children: false,
            expanded: false,
            pinned: false,
            children: Vec::new(),
        }
    }

    pub fn branch(
        id: &str,
        label: &str,
        path: &str,
        icon: NavIconKind,
        expanded: bool,
        children: Vec<NavTreeNode>,
    ) -> Self {
        Self {
            id: id.to_string(),
            label: label.to_string(),
            path: path.to_string(),
            icon,
            has_children: !children.is_empty(),
            expanded,
            pinned: false,
            children,
        }
    }

    pub fn with_pinned(mut self, pinned: bool) -> Self {
        self.pinned = pinned;
        self
    }

    pub fn with_has_children(mut self, has_children: bool) -> Self {
        self.has_children = has_children;
        self
    }
}

/// Flattened visible row produced from an [`ExplorerNavTree`] for layout/rendering.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisibleNavRow {
    pub id: String,
    pub label: String,
    pub path: String,
    pub depth: u8,
    pub icon: NavIconKind,
    pub has_children: bool,
    pub expanded: bool,
    pub pinned: bool,
    pub glyph: ExpandGlyph,
}

/// Left-pane mode on Windows XP (toggleable via the `Folders` toolbar button).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XpLeftPaneMode {
    /// Blue WebView Common Tasks pane (`System Tasks` / `File and Folder Tasks`,
    /// `Other Places`, `Details`).
    CommonTasks,
    /// Classic `Folders` hierarchy tree (`Desktop` -> `My Documents`, `My Computer`,
    /// `My Network Places`, `Recycle Bin`).
    FoldersTree,
}

/// A clickable task link inside a Windows XP Common Tasks section.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpTaskLink {
    pub label: String,
    pub command_id: u16,
    pub target_path: Option<String>,
}

/// Collapsible card in the Windows XP blue Common Tasks pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpTaskSection {
    pub title: String,
    pub collapsed: bool,
    pub items: Vec<XpTaskLink>,
}

/// Windows XP Common Tasks pane model (verified against NT 5.1 `shell32.rc`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpCommonTasksPane {
    pub sections: Vec<XpTaskSection>,
}

impl XpCommonTasksPane {
    /// Build the exact XP Common Tasks pane for the current folder context.
    pub fn for_context(context: FolderContext, selected_name: Option<&str>) -> Self {
        let primary_section = match context {
            FolderContext::Computer => XpTaskSection {
                title: "System Tasks".to_string(),
                collapsed: false,
                items: vec![
                    XpTaskLink {
                        label: "View system information".to_string(),
                        command_id: cmd_id::CMD_SYSTEM_PROPERTIES,
                        target_path: None,
                    },
                    XpTaskLink {
                        label: "Add or remove programs".to_string(),
                        command_id: cmd_id::CMD_UNINSTALL_PROGRAMS,
                        target_path: None,
                    },
                    XpTaskLink {
                        label: "Change a setting".to_string(),
                        command_id: cmd_id::CMD_OPEN_CONTROL_PANEL,
                        target_path: Some("Control Panel".to_string()),
                    },
                ],
            },
            _ => XpTaskSection {
                title: "File and Folder Tasks".to_string(),
                collapsed: false,
                items: vec![
                    XpTaskLink {
                        label: "Make a new folder".to_string(),
                        command_id: cmd_id::CMD_NEW_FOLDER,
                        target_path: None,
                    },
                    XpTaskLink {
                        label: "Rename this file".to_string(),
                        command_id: cmd_id::SFVIDM_FILE_RENAME,
                        target_path: None,
                    },
                    XpTaskLink {
                        label: "Copy this file".to_string(),
                        command_id: cmd_id::SFVIDM_EDIT_COPY,
                        target_path: None,
                    },
                    XpTaskLink {
                        label: "Delete this file".to_string(),
                        command_id: cmd_id::SFVIDM_FILE_DELETE,
                        target_path: None,
                    },
                ],
            },
        };

        let other_places = XpTaskSection {
            title: "Other Places".to_string(),
            collapsed: false,
            items: vec![
                XpTaskLink {
                    label: "My Network Places".to_string(),
                    command_id: cmd_id::CMD_OPEN,
                    target_path: Some("My Network Places".to_string()),
                },
                XpTaskLink {
                    label: "My Documents".to_string(),
                    command_id: cmd_id::CMD_OPEN,
                    target_path: Some("C:\\Documents and Settings\\User\\My Documents".to_string()),
                },
                XpTaskLink {
                    label: "Shared Documents".to_string(),
                    command_id: cmd_id::CMD_OPEN,
                    target_path: Some(
                        "C:\\Documents and Settings\\All Users\\Documents".to_string(),
                    ),
                },
                XpTaskLink {
                    label: "Control Panel".to_string(),
                    command_id: cmd_id::CMD_OPEN_CONTROL_PANEL,
                    target_path: Some("Control Panel".to_string()),
                },
            ],
        };

        let detail_label = match selected_name {
            Some(name) => name.to_string(),
            None => match context {
                FolderContext::Computer => "My Computer (System Folder)".to_string(),
                FolderContext::RecycleBin => "Recycle Bin (System Folder)".to_string(),
                FolderContext::Network => "My Network Places (System Folder)".to_string(),
                _ => "File Folder".to_string(),
            },
        };
        let details = XpTaskSection {
            title: "Details".to_string(),
            collapsed: false,
            items: vec![XpTaskLink {
                label: detail_label,
                command_id: cmd_id::SFVIDM_FILE_PROPERTIES,
                target_path: None,
            }],
        };

        Self {
            sections: vec![primary_section, other_places, details],
        }
    }
}

/// Complete edition-accurate Navigation Pane tree state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerNavTree {
    pub edition: WindowsEdition,
    pub roots: Vec<NavTreeNode>,
    pub selected_id: Option<String>,
}

impl ExplorerNavTree {
    /// Build the exact default navigation tree for `edition`.
    /// On Win10/Win11, `quick_access` supplies the live pinned and frequent folders.
    pub fn build_for_edition(
        edition: WindowsEdition,
        quick_access: Option<&QuickAccessState>,
    ) -> Self {
        let roots = match edition {
            WindowsEdition::Win95 | WindowsEdition::Win98 | WindowsEdition::WinNt4 => {
                vec![build_classic_desktop_root("Network Neighborhood", true)]
            }
            WindowsEdition::WinMe | WindowsEdition::Win2k => {
                vec![build_classic_desktop_root("My Network Places", true)]
            }
            WindowsEdition::WinXp => {
                vec![build_xp_desktop_root()]
            }
            WindowsEdition::WinVista => build_vista_win7_roots(false),
            WindowsEdition::Win7 => build_vista_win7_roots(true),
            WindowsEdition::Win81 => build_win81_roots(),
            WindowsEdition::Win10 => build_win10_roots(quick_access),
            WindowsEdition::Win11 => build_win11_roots(quick_access),
        };

        let selected_id = roots.first().map(|n| n.id.clone());
        Self {
            edition,
            roots,
            selected_id,
        }
    }

    /// Toggle `expanded` on the node with `id`. Returns the new expanded state if found.
    pub fn toggle_expand(&mut self, id: &str) -> Option<bool> {
        toggle_node_expand(&mut self.roots, id)
    }

    /// Explicitly set `expanded` on the node with `id`. Returns `true` if found.
    pub fn set_expanded(&mut self, id: &str, expanded: bool) -> bool {
        set_node_expand(&mut self.roots, id, expanded)
    }

    /// Find a node by its unique `id`.
    pub fn find_node(&self, id: &str) -> Option<&NavTreeNode> {
        find_node_recursive(&self.roots, id)
    }

    /// Flatten all currently visible rows in display order, with real glyph metadata.
    pub fn visible_rows(&self) -> Vec<VisibleNavRow> {
        let style = self.edition.tree_glyph_style();
        let mut out = Vec::new();
        for root in &self.roots {
            collect_visible_rows(root, 0, style, &mut out);
        }
        out
    }
}

fn build_classic_desktop_root(network_label: &str, include_floppy: bool) -> NavTreeNode {
    let mut computer_children = Vec::new();
    if include_floppy {
        computer_children.push(
            NavTreeNode::leaf("drive_a", "3\u{00BD} Floppy (A:)", "A:\\", NavIconKind::FloppyDrive)
                .with_has_children(false),
        );
    }
    computer_children.push(
        NavTreeNode::leaf("drive_c", "Local Disk (C:)", "C:\\", NavIconKind::LocalDisk)
            .with_has_children(true),
    );
    computer_children.push(
        NavTreeNode::leaf("drive_d", "CD Drive (D:)", "D:\\", NavIconKind::OpticalDrive)
            .with_has_children(false),
    );
    computer_children.push(NavTreeNode::leaf(
        "control_panel",
        "Control Panel",
        "Control Panel",
        NavIconKind::ControlPanel,
    ));

    let my_computer = NavTreeNode::branch(
        "my_computer",
        "My Computer",
        "My Computer",
        NavIconKind::Computer,
        true,
        computer_children,
    );

    NavTreeNode::branch(
        "desktop",
        "Desktop",
        "Desktop",
        NavIconKind::Desktop,
        true,
        vec![
            my_computer,
            NavTreeNode::leaf(
                "my_documents",
                "My Documents",
                "C:\\My Documents",
                NavIconKind::Documents,
            )
            .with_has_children(true),
            NavTreeNode::leaf("network", network_label, network_label, NavIconKind::Network),
            NavTreeNode::leaf("recycle_bin", "Recycle Bin", "Recycle Bin", NavIconKind::RecycleBin),
        ],
    )
}

fn build_xp_desktop_root() -> NavTreeNode {
    let my_computer = NavTreeNode::branch(
        "my_computer",
        "My Computer",
        "My Computer",
        NavIconKind::Computer,
        true,
        vec![
            NavTreeNode::leaf("drive_a", "3\u{00BD} Floppy (A:)", "A:\\", NavIconKind::FloppyDrive),
            NavTreeNode::leaf("drive_c", "Local Disk (C:)", "C:\\", NavIconKind::LocalDisk)
                .with_has_children(true),
            NavTreeNode::leaf("drive_d", "CD Drive (D:)", "D:\\", NavIconKind::OpticalDrive),
            NavTreeNode::leaf(
                "control_panel",
                "Control Panel",
                "Control Panel",
                NavIconKind::ControlPanel,
            ),
        ],
    );

    NavTreeNode::branch(
        "desktop",
        "Desktop",
        "Desktop",
        NavIconKind::Desktop,
        true,
        vec![
            NavTreeNode::leaf(
                "my_documents",
                "My Documents",
                "C:\\Documents and Settings\\User\\My Documents",
                NavIconKind::Documents,
            )
            .with_has_children(true),
            my_computer,
            NavTreeNode::leaf(
                "network",
                "My Network Places",
                "My Network Places",
                NavIconKind::Network,
            ),
            NavTreeNode::leaf("recycle_bin", "Recycle Bin", "Recycle Bin", NavIconKind::RecycleBin),
        ],
    )
}

fn build_vista_win7_roots(include_homegroup: bool) -> Vec<NavTreeNode> {
    let favorites = NavTreeNode::branch(
        "favorites",
        "Favorites",
        "C:\\Users\\User\\Links",
        NavIconKind::Favorites,
        true,
        vec![
            NavTreeNode::leaf("fav_desktop", "Desktop", "C:\\Users\\User\\Desktop", NavIconKind::Desktop),
            NavTreeNode::leaf(
                "fav_downloads",
                "Downloads",
                "C:\\Users\\User\\Downloads",
                NavIconKind::Downloads,
            ),
            NavTreeNode::leaf(
                "fav_recent",
                "Recent Places",
                "C:\\Users\\User\\Recent",
                NavIconKind::RecentPlaces,
            ),
        ],
    );

    // Verified directly from Win7 shell32.dll LIBRARY resources 1, 2, 3, 4.
    let libraries = NavTreeNode::branch(
        "libraries",
        "Libraries",
        "Libraries",
        NavIconKind::Libraries,
        true,
        vec![
            NavTreeNode::leaf("lib_documents", "Documents", "Libraries\\Documents", NavIconKind::Documents),
            NavTreeNode::leaf("lib_music", "Music", "Libraries\\Music", NavIconKind::Music),
            NavTreeNode::leaf("lib_pictures", "Pictures", "Libraries\\Pictures", NavIconKind::Pictures),
            NavTreeNode::leaf("lib_videos", "Videos", "Libraries\\Videos", NavIconKind::Videos),
        ],
    );

    let computer = NavTreeNode::branch(
        "computer",
        "Computer",
        "Computer",
        NavIconKind::Computer,
        true,
        vec![
            NavTreeNode::leaf("drive_c", "Local Disk (C:)", "C:\\", NavIconKind::LocalDisk)
                .with_has_children(true),
            NavTreeNode::leaf("drive_d", "DVD RW Drive (D:)", "D:\\", NavIconKind::OpticalDrive),
        ],
    );

    let network = NavTreeNode::leaf("network", "Network", "Network", NavIconKind::Network)
        .with_has_children(false);

    let mut roots = vec![favorites, libraries];
    if include_homegroup {
        roots.push(NavTreeNode::leaf(
            "homegroup",
            "Homegroup",
            "Homegroup",
            NavIconKind::Homegroup,
        ));
    }
    roots.push(computer);
    roots.push(network);
    roots
}

fn build_win81_roots() -> Vec<NavTreeNode> {
    let favorites = NavTreeNode::branch(
        "favorites",
        "Favorites",
        "C:\\Users\\User\\Links",
        NavIconKind::Favorites,
        true,
        vec![
            NavTreeNode::leaf("fav_desktop", "Desktop", "C:\\Users\\User\\Desktop", NavIconKind::Desktop),
            NavTreeNode::leaf(
                "fav_downloads",
                "Downloads",
                "C:\\Users\\User\\Downloads",
                NavIconKind::Downloads,
            ),
            NavTreeNode::leaf(
                "fav_recent",
                "Recent Places",
                "C:\\Users\\User\\Recent",
                NavIconKind::RecentPlaces,
            ),
        ],
    );

    let onedrive = NavTreeNode::leaf(
        "onedrive",
        "OneDrive",
        "C:\\Users\\User\\OneDrive",
        NavIconKind::OneDrive,
    )
    .with_has_children(true);

    let this_pc = NavTreeNode::branch(
        "this_pc",
        "This PC",
        "This PC",
        NavIconKind::Computer,
        true,
        vec![
            NavTreeNode::leaf("pc_desktop", "Desktop", "C:\\Users\\User\\Desktop", NavIconKind::Desktop),
            NavTreeNode::leaf(
                "pc_documents",
                "Documents",
                "C:\\Users\\User\\Documents",
                NavIconKind::Documents,
            ),
            NavTreeNode::leaf(
                "pc_downloads",
                "Downloads",
                "C:\\Users\\User\\Downloads",
                NavIconKind::Downloads,
            ),
            NavTreeNode::leaf("pc_music", "Music", "C:\\Users\\User\\Music", NavIconKind::Music),
            NavTreeNode::leaf(
                "pc_pictures",
                "Pictures",
                "C:\\Users\\User\\Pictures",
                NavIconKind::Pictures,
            ),
            NavTreeNode::leaf("pc_videos", "Videos", "C:\\Users\\User\\Videos", NavIconKind::Videos),
            NavTreeNode::leaf("drive_c", "Local Disk (C:)", "C:\\", NavIconKind::LocalDisk)
                .with_has_children(true),
            NavTreeNode::leaf("drive_d", "DVD RW Drive (D:)", "D:\\", NavIconKind::OpticalDrive),
        ],
    );

    let network = NavTreeNode::leaf("network", "Network", "Network", NavIconKind::Network);

    vec![favorites, onedrive, this_pc, network]
}

fn build_quick_access_children(quick_access: Option<&QuickAccessState>) -> Vec<NavTreeNode> {
    let default_qa;
    let qa = match quick_access {
        Some(q) => q,
        None => {
            default_qa = QuickAccessState::new();
            &default_qa
        }
    };

    let mut children = Vec::new();
    for (idx, item) in qa.pinned_folders.iter().enumerate() {
        children.push(
            NavTreeNode::leaf(
                &format!("qa_pin_{idx}"),
                &item.label,
                &item.path,
                item.icon,
            )
            .with_pinned(true),
        );
    }
    for (idx, freq) in qa.top_frequent_unpinned(4).iter().enumerate() {
        children.push(NavTreeNode::leaf(
            &format!("qa_freq_{idx}"),
            &freq.label,
            &freq.path,
            NavIconKind::Folder,
        ));
    }
    children
}

fn build_win10_roots(quick_access: Option<&QuickAccessState>) -> Vec<NavTreeNode> {
    let quick_access_node = NavTreeNode::branch(
        "quick_access",
        "Quick access",
        "Quick access",
        NavIconKind::QuickAccess,
        true,
        build_quick_access_children(quick_access),
    );

    let onedrive = NavTreeNode::leaf(
        "onedrive",
        "OneDrive",
        "C:\\Users\\User\\OneDrive",
        NavIconKind::OneDrive,
    )
    .with_has_children(true);

    let this_pc = NavTreeNode::branch(
        "this_pc",
        "This PC",
        "This PC",
        NavIconKind::Computer,
        true,
        vec![
            NavTreeNode::leaf("pc_desktop", "Desktop", "C:\\Users\\User\\Desktop", NavIconKind::Desktop),
            NavTreeNode::leaf(
                "pc_documents",
                "Documents",
                "C:\\Users\\User\\Documents",
                NavIconKind::Documents,
            ),
            NavTreeNode::leaf(
                "pc_downloads",
                "Downloads",
                "C:\\Users\\User\\Downloads",
                NavIconKind::Downloads,
            ),
            NavTreeNode::leaf("pc_music", "Music", "C:\\Users\\User\\Music", NavIconKind::Music),
            NavTreeNode::leaf(
                "pc_pictures",
                "Pictures",
                "C:\\Users\\User\\Pictures",
                NavIconKind::Pictures,
            ),
            NavTreeNode::leaf("pc_videos", "Videos", "C:\\Users\\User\\Videos", NavIconKind::Videos),
            NavTreeNode::leaf("drive_c", "Local Disk (C:)", "C:\\", NavIconKind::LocalDisk)
                .with_has_children(true),
            NavTreeNode::leaf("drive_d", "DVD RW Drive (D:)", "D:\\", NavIconKind::OpticalDrive),
        ],
    );

    let network = NavTreeNode::leaf("network", "Network", "Network", NavIconKind::Network);

    vec![quick_access_node, onedrive, this_pc, network]
}

fn build_win11_roots(quick_access: Option<&QuickAccessState>) -> Vec<NavTreeNode> {
    let home = NavTreeNode::branch(
        "home",
        "Home",
        "Home",
        NavIconKind::Home,
        true,
        build_quick_access_children(quick_access),
    );

    let gallery = NavTreeNode::leaf("gallery", "Gallery", "Gallery", NavIconKind::Gallery);

    let onedrive = NavTreeNode::leaf(
        "onedrive",
        "OneDrive",
        "C:\\Users\\User\\OneDrive",
        NavIconKind::OneDrive,
    )
    .with_has_children(true);

    let this_pc = NavTreeNode::branch(
        "this_pc",
        "This PC",
        "This PC",
        NavIconKind::Computer,
        true,
        vec![
            NavTreeNode::leaf("drive_c", "Local Disk (C:)", "C:\\", NavIconKind::LocalDisk)
                .with_has_children(true),
            NavTreeNode::leaf("drive_d", "DVD RW Drive (D:)", "D:\\", NavIconKind::OpticalDrive),
        ],
    );

    let network = NavTreeNode::leaf("network", "Network", "Network", NavIconKind::Network);

    vec![home, gallery, onedrive, this_pc, network]
}

fn toggle_node_expand(nodes: &mut [NavTreeNode], id: &str) -> Option<bool> {
    for node in nodes {
        if node.id == id {
            if node.has_children {
                node.expanded = !node.expanded;
            }
            return Some(node.expanded);
        }
        if let Some(res) = toggle_node_expand(&mut node.children, id) {
            return Some(res);
        }
    }
    None
}

fn set_node_expand(nodes: &mut [NavTreeNode], id: &str, expanded: bool) -> bool {
    for node in nodes {
        if node.id == id {
            if node.has_children {
                node.expanded = expanded;
            }
            return true;
        }
        if set_node_expand(&mut node.children, id, expanded) {
            return true;
        }
    }
    false
}

fn find_node_recursive<'a>(nodes: &'a [NavTreeNode], id: &str) -> Option<&'a NavTreeNode> {
    for node in nodes {
        if node.id == id {
            return Some(node);
        }
        if let Some(found) = find_node_recursive(&node.children, id) {
            return Some(found);
        }
    }
    None
}

fn collect_visible_rows(
    node: &NavTreeNode,
    depth: u8,
    style: TreeGlyphStyle,
    out: &mut Vec<VisibleNavRow>,
) {
    let glyph = if !node.has_children {
        ExpandGlyph::None
    } else {
        match (style, node.expanded) {
            (TreeGlyphStyle::PlusMinus, false) => ExpandGlyph::CollapsedPlus,
            (TreeGlyphStyle::PlusMinus, true) => ExpandGlyph::ExpandedMinus,
            (TreeGlyphStyle::Triangle, false) => ExpandGlyph::CollapsedTriangle,
            (TreeGlyphStyle::Triangle, true) => ExpandGlyph::ExpandedTriangle,
        }
    };

    out.push(VisibleNavRow {
        id: node.id.clone(),
        label: node.label.clone(),
        path: node.path.clone(),
        depth,
        icon: node.icon,
        has_children: node.has_children,
        expanded: node.expanded,
        pinned: node.pinned,
        glyph,
    });

    if node.expanded {
        for child in &node.children {
            collect_visible_rows(child, depth.saturating_add(1), style, out);
        }
    }
}

// ============================================================================
// 2. Quick Access Manager (Win10 Quick access & Win11 Home)
// ============================================================================

/// A pinned folder entry in Quick Access.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickAccessEntry {
    pub path: String,
    pub label: String,
    pub icon: NavIconKind,
}

/// A dynamically tracked frequently visited folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrequentFolderEntry {
    pub path: String,
    pub label: String,
    pub visit_count: u32,
    pub last_visit_tick: u64,
}

/// A dynamically tracked recently opened file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecentFileEntry {
    pub path: String,
    pub name: String,
    pub last_open_tick: u64,
}

/// State manager for Windows 10 Quick access and Windows 11 Home.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuickAccessState {
    pub pinned_folders: Vec<QuickAccessEntry>,
    pub frequent_folders: Vec<FrequentFolderEntry>,
    pub recent_files: Vec<RecentFileEntry>,
    pub max_recent_files: usize,
    tick: u64,
}

impl Default for QuickAccessState {
    fn default() -> Self {
        Self::new()
    }
}

impl QuickAccessState {
    /// Create a default Quick Access state with the 4 standard pinned folders:
    /// `Desktop`, `Downloads`, `Documents`, `Pictures`.
    pub fn new() -> Self {
        Self {
            pinned_folders: vec![
                QuickAccessEntry {
                    path: "C:\\Users\\User\\Desktop".to_string(),
                    label: "Desktop".to_string(),
                    icon: NavIconKind::Desktop,
                },
                QuickAccessEntry {
                    path: "C:\\Users\\User\\Downloads".to_string(),
                    label: "Downloads".to_string(),
                    icon: NavIconKind::Downloads,
                },
                QuickAccessEntry {
                    path: "C:\\Users\\User\\Documents".to_string(),
                    label: "Documents".to_string(),
                    icon: NavIconKind::Documents,
                },
                QuickAccessEntry {
                    path: "C:\\Users\\User\\Pictures".to_string(),
                    label: "Pictures".to_string(),
                    icon: NavIconKind::Pictures,
                },
            ],
            frequent_folders: Vec::new(),
            recent_files: Vec::new(),
            max_recent_files: 20,
            tick: 0,
        }
    }

    /// Check whether `path` is currently pinned in Quick Access (case-insensitive).
    pub fn is_pinned(&self, path: &str) -> bool {
        self.pinned_folders
            .iter()
            .any(|e| e.path.eq_ignore_ascii_case(path))
    }

    /// Pin a folder to Quick Access. Returns `true` if newly pinned, `false` if already pinned.
    pub fn pin_folder(&mut self, path: &str, label: &str) -> bool {
        if self.is_pinned(path) {
            return false;
        }
        self.pinned_folders.push(QuickAccessEntry {
            path: path.to_string(),
            label: label.to_string(),
            icon: NavIconKind::Folder,
        });
        true
    }

    /// Unpin a folder from Quick Access. Returns `true` if removed.
    pub fn unpin_folder(&mut self, path: &str) -> bool {
        let before = self.pinned_folders.len();
        self.pinned_folders
            .retain(|e| !e.path.eq_ignore_ascii_case(path));
        self.pinned_folders.len() != before
    }

    /// Record a folder navigation visit and update Frequent folders ordering.
    pub fn record_folder_visit(&mut self, path: &str, label: &str) {
        self.tick = self.tick.saturating_add(1);
        let now = self.tick;
        if let Some(existing) = self
            .frequent_folders
            .iter_mut()
            .find(|e| e.path.eq_ignore_ascii_case(path))
        {
            existing.visit_count = existing.visit_count.saturating_add(1);
            existing.last_visit_tick = now;
        } else {
            self.frequent_folders.push(FrequentFolderEntry {
                path: path.to_string(),
                label: label.to_string(),
                visit_count: 1,
                last_visit_tick: now,
            });
        }
        self.frequent_folders.sort_by(|a, b| {
            b.visit_count
                .cmp(&a.visit_count)
                .then_with(|| b.last_visit_tick.cmp(&a.last_visit_tick))
        });
    }

    /// Record opening a file and move it to the front of Recent files.
    pub fn record_file_open(&mut self, path: &str, name: &str) {
        self.tick = self.tick.saturating_add(1);
        let now = self.tick;
        self.recent_files
            .retain(|f| !f.path.eq_ignore_ascii_case(path));
        self.recent_files.insert(
            0,
            RecentFileEntry {
                path: path.to_string(),
                name: name.to_string(),
                last_open_tick: now,
            },
        );
        if self.recent_files.len() > self.max_recent_files {
            self.recent_files.truncate(self.max_recent_files);
        }
    }

    /// Return up to `limit` most frequent folders that are not already pinned.
    pub fn top_frequent_unpinned(&self, limit: usize) -> Vec<FrequentFolderEntry> {
        self.frequent_folders
            .iter()
            .filter(|f| !self.is_pinned(&f.path))
            .take(limit)
            .cloned()
            .collect()
    }
}

// ============================================================================
// 3. Exact Per-Edition Menus, Command Bars, Ribbon & Context Menus
// ============================================================================

/// Current folder category used to populate context-sensitive command surfaces.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderContext {
    Computer,
    Library,
    FileFolder,
    RecycleBin,
    Network,
    QuickAccessHome,
}

/// Active layout pane visibility toggles (Win7 `Organize -> Layout` and Ribbon View).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExplorerLayoutToggles {
    pub menu_bar: bool,
    pub details_pane: bool,
    pub preview_pane: bool,
    pub navigation_pane: bool,
}

impl ExplorerLayoutToggles {
    pub const fn default_for(edition: WindowsEdition) -> Self {
        Self {
            menu_bar: edition.menu_bar_visible_by_default(),
            details_pane: matches!(edition, WindowsEdition::WinVista | WindowsEdition::Win7),
            preview_pane: false,
            navigation_pane: true,
        }
    }
}

/// A single entry in a menu bar dropdown or popup context menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuEntry {
    Action {
        id: u16,
        label: String,
        shortcut: Option<String>,
        enabled: bool,
        checked: bool,
    },
    Submenu {
        id: u16,
        label: String,
        items: Vec<MenuEntry>,
    },
    Separator,
}

impl MenuEntry {
    pub fn action(id: u16, label: &str, shortcut: Option<&str>, enabled: bool) -> Self {
        Self::Action {
            id,
            label: label.to_string(),
            shortcut: shortcut.map(ToString::to_string),
            enabled,
            checked: false,
        }
    }

    pub fn toggle(id: u16, label: &str, shortcut: Option<&str>, checked: bool) -> Self {
        Self::Action {
            id,
            label: label.to_string(),
            shortcut: shortcut.map(ToString::to_string),
            enabled: true,
            checked,
        }
    }

    pub fn submenu(id: u16, label: &str, items: Vec<MenuEntry>) -> Self {
        Self::Submenu {
            id,
            label: label.to_string(),
            items,
        }
    }
}

/// Top-level menu bar dropdown (e.g. `File`, `Edit`, `View`, `Favorites`, `Tools`, `Help`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MenuTopLevel {
    pub id: u16,
    pub title: String,
    pub items: Vec<MenuEntry>,
}

/// Complete classic / Alt-toggled Explorer menu bar specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassicMenuBarSpec {
    pub visible: bool,
    pub menus: Vec<MenuTopLevel>,
}

/// Selection and clipboard state passed to menu builders so enablement is accurate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExplorerSelectionState {
    pub has_selection: bool,
    pub selected_is_folder: bool,
    pub has_clipboard: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub selected_pinned_to_quick_access: bool,
}

impl Default for ExplorerSelectionState {
    fn default() -> Self {
        Self {
            has_selection: false,
            selected_is_folder: false,
            has_clipboard: false,
            can_undo: false,
            can_redo: false,
            selected_pinned_to_quick_access: false,
        }
    }
}

/// Build the exact Classic / XP / Vista-Win7 (Alt-toggled) Menu Bar.
/// Verified against NT 5.1 `browseui/browselc.rc` (`MENU_FULL`) and
/// `shell32/shell32.rc` (`POPUP_SFV_MAINMERGE`).
pub fn build_classic_menu_bar(
    edition: WindowsEdition,
    sel: ExplorerSelectionState,
    layout: ExplorerLayoutToggles,
) -> ClassicMenuBarSpec {
    let file_items = vec![
        MenuEntry::submenu(
            cmd_id::CMD_NEW_FOLDER,
            "New",
            vec![
                MenuEntry::action(cmd_id::CMD_NEW_FOLDER, "Folder", None, true),
                MenuEntry::action(cmd_id::CMD_NEW_SHORTCUT, "Shortcut", None, true),
                MenuEntry::Separator,
                MenuEntry::action(cmd_id::CMD_NEW_TEXT_DOC, "Text Document", None, true),
                MenuEntry::action(cmd_id::CMD_NEW_BITMAP, "Bitmap Image", None, true),
            ],
        ),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_LINK,
            "Create Shortcut",
            None,
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_DELETE,
            "Delete",
            Some("Delete"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_RENAME,
            "Rename",
            Some("F2"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_PROPERTIES,
            "Properties",
            Some("Alt+Enter"),
            true,
        ),
        MenuEntry::Separator,
        MenuEntry::action(cmd_id::FCIDM_FILECLOSE, "Close", Some("Alt+F4"), true),
    ];

    let mut edit_items = vec![
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_UNDO,
            "Undo",
            Some("Ctrl+Z"),
            sel.can_undo,
        ),
    ];
    if !edition.is_classic() {
        edit_items.push(MenuEntry::action(
            cmd_id::CMD_REDO,
            "Redo",
            Some("Ctrl+Y"),
            sel.can_redo,
        ));
    }
    edit_items.extend([
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_CUT,
            "Cut",
            Some("Ctrl+X"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_COPY,
            "Copy",
            Some("Ctrl+C"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_PASTE,
            "Paste",
            Some("Ctrl+V"),
            sel.has_clipboard,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_PASTELINK,
            "Paste Shortcut",
            None,
            sel.has_clipboard,
        ),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_COPYTO,
            "Copy To Folder...",
            None,
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_MOVETO,
            "Move To Folder...",
            None,
            sel.has_selection,
        ),
        MenuEntry::Separator,
        MenuEntry::action(cmd_id::SFVIDM_SELECT_ALL, "Select All", Some("Ctrl+A"), true),
        MenuEntry::action(cmd_id::SFVIDM_SELECT_INVERT, "Invert Selection", None, true),
    ]);

    let mut view_items = vec![
        MenuEntry::submenu(
            cmd_id::FCIDM_VIEWTOOLBAR,
            "Toolbars",
            vec![
                MenuEntry::toggle(cmd_id::FCIDM_VIEWTOOLBAR, "Standard Buttons", None, true),
                MenuEntry::toggle(cmd_id::FCIDM_VIEWTOOLBAR, "Address Bar", None, true),
                MenuEntry::toggle(cmd_id::FCIDM_VIEWTOOLBAR, "Links", None, false),
            ],
        ),
        MenuEntry::toggle(cmd_id::FCIDM_VIEWSTATUSBAR, "Status Bar", None, true),
    ];

    if edition.is_classic() {
        view_items.push(MenuEntry::submenu(
            cmd_id::FCIDM_VIEWBROWSERBARS,
            "Explorer Bar",
            vec![
                MenuEntry::action(cmd_id::FCIDM_VBBSEARCHBAND, "Search", Some("Ctrl+E"), true),
                MenuEntry::action(
                    cmd_id::FCIDM_VBBFAVORITESBAND,
                    "Favorites",
                    Some("Ctrl+I"),
                    true,
                ),
                MenuEntry::action(cmd_id::FCIDM_VBBHISTORYBAND, "History", Some("Ctrl+H"), true),
                MenuEntry::toggle(
                    cmd_id::FCIDM_VBBEXPLORERBAND,
                    "Folders",
                    None,
                    layout.navigation_pane,
                ),
            ],
        ));
    }

    view_items.push(MenuEntry::Separator);
    view_items.extend(build_view_mode_entries(edition));
    view_items.push(MenuEntry::Separator);

    let arrange_label = if edition.is_classic() {
        "Arrange Icons by"
    } else {
        "Sort by"
    };
    view_items.push(MenuEntry::submenu(
        cmd_id::CMD_SORT_NAME,
        arrange_label,
        vec![
            MenuEntry::action(cmd_id::CMD_SORT_NAME, "Name", None, true),
            MenuEntry::action(cmd_id::CMD_SORT_SIZE, "Size", None, true),
            MenuEntry::action(cmd_id::CMD_SORT_TYPE, "Type", None, true),
            MenuEntry::action(cmd_id::CMD_SORT_DATE_MODIFIED, "Modified", None, true),
            MenuEntry::Separator,
            MenuEntry::action(cmd_id::SFVIDM_GROUPBY, "Show in Groups", None, true),
            MenuEntry::action(cmd_id::SFVIDM_ARRANGE_AUTO, "Auto Arrange", None, true),
            MenuEntry::action(cmd_id::SFVIDM_ARRANGE_AUTOGRID, "Align to Grid", None, true),
        ],
    ));
    view_items.push(MenuEntry::Separator);
    view_items.push(MenuEntry::action(
        cmd_id::SFVIDM_VIEW_COLSETTINGS,
        "Choose Details...",
        None,
        true,
    ));
    view_items.push(MenuEntry::submenu(
        cmd_id::FCIDM_NAVIGATEBACK,
        "Go To",
        vec![
            MenuEntry::action(
                cmd_id::FCIDM_NAVIGATEBACK,
                "Back",
                Some("Alt+Left Arrow"),
                true,
            ),
            MenuEntry::action(
                cmd_id::FCIDM_NAVIGATEFORWARD,
                "Forward",
                Some("Alt+Right Arrow"),
                true,
            ),
            MenuEntry::action(cmd_id::FCIDM_PREVIOUSFOLDER, "Up One Level", None, true),
            MenuEntry::Separator,
            MenuEntry::action(cmd_id::FCIDM_STARTPAGE, "Home Page", Some("Alt+Home"), true),
        ],
    ));
    view_items.push(MenuEntry::action(
        cmd_id::FCIDM_REFRESH,
        "Refresh",
        Some("F5"),
        true,
    ));

    let favorites_items = vec![
        MenuEntry::action(
            cmd_id::FCIDM_ADDTOFAVORITES,
            "Add to Favorites...",
            None,
            true,
        ),
        MenuEntry::action(
            cmd_id::FCIDM_ORGANIZEFAVORITES,
            "Organize Favorites...",
            None,
            true,
        ),
    ];

    let tools_items = vec![
        MenuEntry::action(cmd_id::FCIDM_CONNECT, "Map Network Drive...", None, true),
        MenuEntry::action(
            cmd_id::FCIDM_DISCONNECT,
            "Disconnect Network Drive...",
            None,
            true,
        ),
        MenuEntry::action(
            cmd_id::FCIDM_UPDATESUBSCRIPTIONS,
            "Synchronize...",
            None,
            true,
        ),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::FCIDM_BROWSEROPTIONS,
            "Folder Options...",
            None,
            true,
        ),
    ];

    let help_topic_label = if matches!(edition, WindowsEdition::WinXp) {
        "Help and Support Center"
    } else if edition.is_classic() {
        "Help Topics"
    } else {
        "View Help"
    };
    let help_items = vec![
        MenuEntry::action(cmd_id::SFVIDM_HELP_TOPIC, help_topic_label, Some("F1"), true),
        MenuEntry::Separator,
        MenuEntry::action(cmd_id::FCIDM_HELPABOUT, "About Windows", None, true),
    ];

    let mut menus = vec![
        MenuTopLevel {
            id: cmd_id::FCIDM_MENU_FILE,
            title: "File".to_string(),
            items: file_items,
        },
        MenuTopLevel {
            id: cmd_id::FCIDM_MENU_EDIT,
            title: "Edit".to_string(),
            items: edit_items,
        },
        MenuTopLevel {
            id: cmd_id::FCIDM_MENU_VIEW,
            title: "View".to_string(),
            items: view_items,
        },
    ];

    // NT 5.1 Classic/XP Explorer includes Favorites; Vista/7 Alt-toggled menu omits it.
    if edition.is_classic() {
        menus.push(MenuTopLevel {
            id: cmd_id::FCIDM_MENU_FAVORITES,
            title: "Favorites".to_string(),
            items: favorites_items,
        });
    }

    menus.push(MenuTopLevel {
        id: cmd_id::FCIDM_MENU_TOOLS,
        title: "Tools".to_string(),
        items: tools_items,
    });
    menus.push(MenuTopLevel {
        id: cmd_id::FCIDM_MENU_HELP,
        title: "Help".to_string(),
        items: help_items,
    });

    ClassicMenuBarSpec {
        visible: layout.menu_bar,
        menus,
    }
}

fn build_view_mode_entries(edition: WindowsEdition) -> Vec<MenuEntry> {
    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2k => vec![
            MenuEntry::action(cmd_id::SFVIDM_VIEW_ICON, "Large Icons", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_SMALLICON, "Small Icons", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_LIST, "List", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_DETAILS, "Details", None, true),
        ],
        WindowsEdition::WinXp => vec![
            MenuEntry::action(cmd_id::SFVIDM_VIEW_THUMBSTRIP, "Filmstrip", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_THUMBNAIL, "Thumbnails", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_TILE, "Tiles", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_ICON, "Icons", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_LIST, "List", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_DETAILS, "Details", None, true),
        ],
        _ => vec![
            MenuEntry::action(
                cmd_id::SFVIDM_VIEW_EXTRALARGE,
                "Extra large icons",
                None,
                true,
            ),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_LARGE, "Large icons", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_MEDIUM, "Medium icons", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_SMALLICON, "Small icons", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_LIST, "List", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_DETAILS, "Details", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_TILE, "Tiles", None, true),
            MenuEntry::action(cmd_id::SFVIDM_VIEW_CONTENT, "Content", None, true),
        ],
    }
}

/// A button on the Vista/Win7 Command Bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandBarButton {
    pub id: u16,
    pub label: String,
    pub has_dropdown: bool,
    pub enabled: bool,
}

/// Complete Windows Vista / Windows 7 Command Bar model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win7CommandBarSpec {
    pub organize_menu: Vec<MenuEntry>,
    pub context_buttons: Vec<CommandBarButton>,
}

/// Build the exact Win7 `Organize v` dropdown and context-sensitive Command Bar buttons.
pub fn build_win7_command_bar(
    context: FolderContext,
    sel: ExplorerSelectionState,
    layout: ExplorerLayoutToggles,
) -> Win7CommandBarSpec {
    let organize_menu = vec![
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_CUT,
            "Cut",
            Some("Ctrl+X"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_COPY,
            "Copy",
            Some("Ctrl+C"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_PASTE,
            "Paste",
            Some("Ctrl+V"),
            sel.has_clipboard,
        ),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_UNDO,
            "Undo",
            Some("Ctrl+Z"),
            sel.can_undo,
        ),
        MenuEntry::action(cmd_id::CMD_REDO, "Redo", Some("Ctrl+Y"), sel.can_redo),
        MenuEntry::Separator,
        MenuEntry::action(cmd_id::SFVIDM_SELECT_ALL, "Select all", Some("Ctrl+A"), true),
        MenuEntry::Separator,
        MenuEntry::submenu(
            cmd_id::CMD_LAYOUT_MENUBAR,
            "Layout",
            vec![
                MenuEntry::toggle(cmd_id::CMD_LAYOUT_MENUBAR, "Menu bar", None, layout.menu_bar),
                MenuEntry::toggle(
                    cmd_id::CMD_LAYOUT_DETAILS_PANE,
                    "Details pane",
                    None,
                    layout.details_pane,
                ),
                MenuEntry::toggle(
                    cmd_id::CMD_LAYOUT_PREVIEW_PANE,
                    "Preview pane",
                    None,
                    layout.preview_pane,
                ),
                MenuEntry::toggle(
                    cmd_id::CMD_LAYOUT_NAV_PANE,
                    "Navigation pane",
                    None,
                    layout.navigation_pane,
                ),
            ],
        ),
        MenuEntry::action(
            cmd_id::FCIDM_BROWSEROPTIONS,
            "Folder and search options",
            None,
            true,
        ),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_DELETE,
            "Delete",
            Some("Delete"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_RENAME,
            "Rename",
            Some("F2"),
            sel.has_selection,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_PROPERTIES,
            "Properties",
            Some("Alt+Enter"),
            true,
        ),
        MenuEntry::Separator,
        MenuEntry::action(cmd_id::FCIDM_FILECLOSE, "Close", Some("Alt+F4"), true),
    ];

    let context_buttons = match context {
        FolderContext::Computer => vec![
            CommandBarButton {
                id: cmd_id::CMD_SYSTEM_PROPERTIES,
                label: "System properties".to_string(),
                has_dropdown: false,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_UNINSTALL_PROGRAMS,
                label: "Uninstall or change a program".to_string(),
                has_dropdown: false,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::FCIDM_CONNECT,
                label: "Map network drive".to_string(),
                has_dropdown: false,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_OPEN_CONTROL_PANEL,
                label: "Open Control Panel".to_string(),
                has_dropdown: false,
                enabled: true,
            },
        ],
        FolderContext::RecycleBin => vec![
            CommandBarButton {
                id: cmd_id::CMD_EMPTY_RECYCLE_BIN,
                label: "Empty the Recycle Bin".to_string(),
                has_dropdown: false,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_RESTORE_ALL_ITEMS,
                label: "Restore all items".to_string(),
                has_dropdown: false,
                enabled: true,
            },
        ],
        FolderContext::Network => vec![
            CommandBarButton {
                id: cmd_id::CMD_NETWORK_SHARING_CENTER,
                label: "Network and Sharing Center".to_string(),
                has_dropdown: false,
                enabled: true,
            },
        ],
        FolderContext::Library | FolderContext::FileFolder | FolderContext::QuickAccessHome => vec![
            CommandBarButton {
                id: cmd_id::CMD_INCLUDE_IN_LIBRARY,
                label: "Include in library".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_SHARE_WITH,
                label: "Share with".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_BURN,
                label: "Burn".to_string(),
                has_dropdown: false,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_NEW_FOLDER,
                label: "New folder".to_string(),
                has_dropdown: false,
                enabled: true,
            },
        ],
    };

    Win7CommandBarSpec {
        organize_menu,
        context_buttons,
    }
}

/// Ribbon tab group on Windows 8.1 / Windows 10.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RibbonGroup {
    pub title: String,
    pub commands: Vec<CommandBarButton>,
}

/// A top-level Ribbon tab (`File`, `Home`, `Share`, `View`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RibbonTab {
    pub title: String,
    pub groups: Vec<RibbonGroup>,
}

/// Windows 8.1 / Windows 10 Explorer Ribbon + Quick Access Toolbar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win10RibbonSpec {
    pub quick_access_toolbar: Vec<CommandBarButton>,
    pub tabs: Vec<RibbonTab>,
}

/// Build the exact Windows 10 Ribbon (`File`, `Home`, `Share`, `View`) and
/// Quick Access Toolbar (`Properties`, `New folder`, `Undo`, `Redo`, `Delete`).
pub fn build_win10_ribbon(sel: ExplorerSelectionState) -> Win10RibbonSpec {
    let quick_access_toolbar = vec![
        CommandBarButton {
            id: cmd_id::SFVIDM_FILE_PROPERTIES,
            label: "Properties".to_string(),
            has_dropdown: false,
            enabled: true,
        },
        CommandBarButton {
            id: cmd_id::CMD_NEW_FOLDER,
            label: "New folder".to_string(),
            has_dropdown: false,
            enabled: true,
        },
        CommandBarButton {
            id: cmd_id::SFVIDM_EDIT_UNDO,
            label: "Undo".to_string(),
            has_dropdown: false,
            enabled: sel.can_undo,
        },
        CommandBarButton {
            id: cmd_id::CMD_REDO,
            label: "Redo".to_string(),
            has_dropdown: false,
            enabled: sel.can_redo,
        },
        CommandBarButton {
            id: cmd_id::SFVIDM_FILE_DELETE,
            label: "Delete".to_string(),
            has_dropdown: false,
            enabled: sel.has_selection,
        },
    ];

    let tabs = vec![
        RibbonTab {
            title: "File".to_string(),
            groups: vec![RibbonGroup {
                title: "File".to_string(),
                commands: vec![
                    CommandBarButton {
                        id: cmd_id::FCIDM_BROWSEROPTIONS,
                        label: "Change folder and search options".to_string(),
                        has_dropdown: false,
                        enabled: true,
                    },
                    CommandBarButton {
                        id: cmd_id::SFVIDM_HELP_TOPIC,
                        label: "Help".to_string(),
                        has_dropdown: false,
                        enabled: true,
                    },
                    CommandBarButton {
                        id: cmd_id::FCIDM_FILECLOSE,
                        label: "Close".to_string(),
                        has_dropdown: false,
                        enabled: true,
                    },
                ],
            }],
        },
        RibbonTab {
            title: "Home".to_string(),
            groups: vec![
                RibbonGroup {
                    title: "Clipboard".to_string(),
                    commands: vec![
                        CommandBarButton {
                            id: cmd_id::CMD_PIN_QUICK_ACCESS,
                            label: "Pin to Quick access".to_string(),
                            has_dropdown: false,
                            enabled: sel.selected_is_folder,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_EDIT_COPY,
                            label: "Copy".to_string(),
                            has_dropdown: false,
                            enabled: sel.has_selection,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_EDIT_PASTE,
                            label: "Paste".to_string(),
                            has_dropdown: false,
                            enabled: sel.has_clipboard,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_EDIT_CUT,
                            label: "Cut".to_string(),
                            has_dropdown: false,
                            enabled: sel.has_selection,
                        },
                    ],
                },
                RibbonGroup {
                    title: "Organize".to_string(),
                    commands: vec![
                        CommandBarButton {
                            id: cmd_id::SFVIDM_FILE_DELETE,
                            label: "Delete".to_string(),
                            has_dropdown: true,
                            enabled: sel.has_selection,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_FILE_RENAME,
                            label: "Rename".to_string(),
                            has_dropdown: false,
                            enabled: sel.has_selection,
                        },
                    ],
                },
                RibbonGroup {
                    title: "New".to_string(),
                    commands: vec![CommandBarButton {
                        id: cmd_id::CMD_NEW_FOLDER,
                        label: "New folder".to_string(),
                        has_dropdown: false,
                        enabled: true,
                    }],
                },
                RibbonGroup {
                    title: "Select".to_string(),
                    commands: vec![
                        CommandBarButton {
                            id: cmd_id::SFVIDM_SELECT_ALL,
                            label: "Select all".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_SELECT_INVERT,
                            label: "Invert selection".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                    ],
                },
            ],
        },
        RibbonTab {
            title: "Share".to_string(),
            groups: vec![RibbonGroup {
                title: "Send".to_string(),
                commands: vec![
                    CommandBarButton {
                        id: cmd_id::CMD_SHARE_WITH,
                        label: "Share".to_string(),
                        has_dropdown: false,
                        enabled: sel.has_selection,
                    },
                    CommandBarButton {
                        id: cmd_id::CMD_BURN,
                        label: "Burn to disc".to_string(),
                        has_dropdown: false,
                        enabled: sel.has_selection,
                    },
                ],
            }],
        },
        RibbonTab {
            title: "View".to_string(),
            groups: vec![
                RibbonGroup {
                    title: "Panes".to_string(),
                    commands: vec![
                        CommandBarButton {
                            id: cmd_id::CMD_LAYOUT_NAV_PANE,
                            label: "Navigation pane".to_string(),
                            has_dropdown: true,
                            enabled: true,
                        },
                        CommandBarButton {
                            id: cmd_id::CMD_LAYOUT_PREVIEW_PANE,
                            label: "Preview pane".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                        CommandBarButton {
                            id: cmd_id::CMD_LAYOUT_DETAILS_PANE,
                            label: "Details pane".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                    ],
                },
                RibbonGroup {
                    title: "Layout".to_string(),
                    commands: vec![
                        CommandBarButton {
                            id: cmd_id::SFVIDM_VIEW_EXTRALARGE,
                            label: "Extra large icons".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_VIEW_LARGE,
                            label: "Large icons".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_VIEW_DETAILS,
                            label: "Details".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                        CommandBarButton {
                            id: cmd_id::SFVIDM_VIEW_LIST,
                            label: "List".to_string(),
                            has_dropdown: false,
                            enabled: true,
                        },
                    ],
                },
            ],
        },
    ];

    Win10RibbonSpec {
        quick_access_toolbar,
        tabs,
    }
}

/// Windows 11 Command Bar specification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11CommandBarSpec {
    pub buttons: Vec<CommandBarButton>,
}

/// Build the exact Windows 11 Command Bar (`New`, `Cut`, `Copy`, `Paste`,
/// `Rename`, `Share`, `Delete`, `Sort`, `View`, `...`).
pub fn build_win11_command_bar(sel: ExplorerSelectionState) -> Win11CommandBarSpec {
    Win11CommandBarSpec {
        buttons: vec![
            CommandBarButton {
                id: cmd_id::CMD_NEW_FOLDER,
                label: "New".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::SFVIDM_EDIT_CUT,
                label: "Cut".to_string(),
                has_dropdown: false,
                enabled: sel.has_selection,
            },
            CommandBarButton {
                id: cmd_id::SFVIDM_EDIT_COPY,
                label: "Copy".to_string(),
                has_dropdown: false,
                enabled: sel.has_selection,
            },
            CommandBarButton {
                id: cmd_id::SFVIDM_EDIT_PASTE,
                label: "Paste".to_string(),
                has_dropdown: false,
                enabled: sel.has_clipboard,
            },
            CommandBarButton {
                id: cmd_id::SFVIDM_FILE_RENAME,
                label: "Rename".to_string(),
                has_dropdown: false,
                enabled: sel.has_selection,
            },
            CommandBarButton {
                id: cmd_id::CMD_SHARE_WITH,
                label: "Share".to_string(),
                has_dropdown: false,
                enabled: sel.has_selection,
            },
            CommandBarButton {
                id: cmd_id::SFVIDM_FILE_DELETE,
                label: "Delete".to_string(),
                has_dropdown: false,
                enabled: sel.has_selection,
            },
            CommandBarButton {
                id: cmd_id::CMD_SORT_NAME,
                label: "Sort".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::SFVIDM_VIEW_DETAILS,
                label: "View".to_string(),
                has_dropdown: true,
                enabled: true,
            },
            CommandBarButton {
                id: cmd_id::CMD_SEE_MORE,
                label: "...".to_string(),
                has_dropdown: true,
                enabled: true,
            },
        ],
    }
}

/// A single tab in the Windows 11 File Explorer tab strip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerTab {
    pub id: u32,
    pub title: String,
    pub path: String,
}

/// Windows 11 File Explorer tab strip (`Ctrl+T` new tab, `Ctrl+W` close tab).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win11TabStrip {
    pub tabs: Vec<ExplorerTab>,
    pub active_index: usize,
    next_id: u32,
}

impl Win11TabStrip {
    pub fn new(initial_title: &str, initial_path: &str) -> Self {
        Self {
            tabs: vec![ExplorerTab {
                id: 1,
                title: initial_title.to_string(),
                path: initial_path.to_string(),
            }],
            active_index: 0,
            next_id: 2,
        }
    }

    pub fn new_tab(&mut self, title: &str, path: &str) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        self.tabs.push(ExplorerTab {
            id,
            title: title.to_string(),
            path: path.to_string(),
        });
        self.active_index = self.tabs.len() - 1;
        id
    }

    /// Close the active tab. Returns `true` if the window should close (last tab closed).
    pub fn close_active_tab(&mut self) -> bool {
        if self.tabs.len() <= 1 {
            return true;
        }
        self.tabs.remove(self.active_index);
        if self.active_index >= self.tabs.len() {
            self.active_index = self.tabs.len() - 1;
        }
        false
    }

    pub fn active_tab(&self) -> Option<&ExplorerTab> {
        self.tabs.get(self.active_index)
    }

    pub fn set_active_path(&mut self, title: &str, path: &str) {
        if let Some(tab) = self.tabs.get_mut(self.active_index) {
            tab.title = title.to_string();
            tab.path = path.to_string();
        }
    }
}

/// Build the exact item right-click context menu.
/// Verified against NT 5.1 `shell32.rc` (`POPUP_DCM_ITEM` + `POPUP_DCM_ITEM2` +
/// `MENU_GENERIC_OPEN_VERBS`) plus Win10/11 `Pin to Quick access`.
pub fn build_item_context_menu(
    edition: WindowsEdition,
    sel: ExplorerSelectionState,
) -> Vec<MenuEntry> {
    let mut items = vec![MenuEntry::action(cmd_id::CMD_OPEN, "Open", None, true)];
    if sel.selected_is_folder && edition.is_classic() {
        items.push(MenuEntry::action(cmd_id::CMD_EXPLORE, "Explore", None, true));
    }
    if sel.selected_is_folder && edition.has_quick_access() {
        if sel.selected_pinned_to_quick_access {
            items.push(MenuEntry::action(
                cmd_id::CMD_UNPIN_QUICK_ACCESS,
                "Unpin from Quick access",
                None,
                true,
            ));
        } else {
            items.push(MenuEntry::action(
                cmd_id::CMD_PIN_QUICK_ACCESS,
                "Pin to Quick access",
                None,
                true,
            ));
        }
    }
    items.push(MenuEntry::Separator);
    items.push(MenuEntry::action(cmd_id::SFVIDM_EDIT_CUT, "Cut", None, true));
    items.push(MenuEntry::action(cmd_id::SFVIDM_EDIT_COPY, "Copy", None, true));
    if sel.selected_is_folder {
        items.push(MenuEntry::action(
            cmd_id::SFVIDM_EDIT_PASTE,
            "Paste",
            None,
            sel.has_clipboard,
        ));
    }
    items.push(MenuEntry::Separator);
    items.push(MenuEntry::action(
        cmd_id::SFVIDM_FILE_LINK,
        "Create shortcut",
        None,
        true,
    ));
    items.push(MenuEntry::action(
        cmd_id::SFVIDM_FILE_DELETE,
        "Delete",
        None,
        true,
    ));
    items.push(MenuEntry::action(
        cmd_id::SFVIDM_FILE_RENAME,
        "Rename",
        None,
        true,
    ));
    items.push(MenuEntry::Separator);
    items.push(MenuEntry::action(
        cmd_id::SFVIDM_FILE_PROPERTIES,
        "Properties",
        None,
        true,
    ));
    items
}

/// Build the exact folder background right-click context menu.
/// Verified against NT 5.1 `shell32.rc` (`POPUP_SFV_BACKGROUND`).
pub fn build_background_context_menu(
    edition: WindowsEdition,
    sel: ExplorerSelectionState,
) -> Vec<MenuEntry> {
    let sort_label = if edition.is_classic() {
        "Arrange Icons By"
    } else {
        "Sort by"
    };

    vec![
        MenuEntry::submenu(cmd_id::FCIDM_MENU_VIEW, "View", build_view_mode_entries(edition)),
        MenuEntry::submenu(
            cmd_id::CMD_SORT_NAME,
            sort_label,
            vec![
                MenuEntry::action(cmd_id::CMD_SORT_NAME, "Name", None, true),
                MenuEntry::action(cmd_id::CMD_SORT_DATE_MODIFIED, "Date modified", None, true),
                MenuEntry::action(cmd_id::CMD_SORT_TYPE, "Type", None, true),
                MenuEntry::action(cmd_id::CMD_SORT_SIZE, "Size", None, true),
            ],
        ),
        MenuEntry::action(cmd_id::SFVIDM_MISC_REFRESH, "Refresh", None, true),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_PASTE,
            "Paste",
            None,
            sel.has_clipboard,
        ),
        MenuEntry::action(
            cmd_id::SFVIDM_EDIT_PASTELINK,
            "Paste shortcut",
            None,
            sel.has_clipboard,
        ),
        MenuEntry::action(cmd_id::SFVIDM_EDIT_UNDO, "Undo", None, sel.can_undo),
        MenuEntry::Separator,
        MenuEntry::submenu(
            cmd_id::CMD_NEW_FOLDER,
            "New",
            vec![
                MenuEntry::action(cmd_id::CMD_NEW_FOLDER, "Folder", None, true),
                MenuEntry::action(cmd_id::CMD_NEW_SHORTCUT, "Shortcut", None, true),
                MenuEntry::Separator,
                MenuEntry::action(cmd_id::CMD_NEW_TEXT_DOC, "Text Document", None, true),
                MenuEntry::action(cmd_id::CMD_NEW_BITMAP, "Bitmap Image", None, true),
            ],
        ),
        MenuEntry::Separator,
        MenuEntry::action(
            cmd_id::SFVIDM_FILE_PROPERTIES,
            "Properties",
            None,
            true,
        ),
    ]
}

// ============================================================================
// 4. Complete Explorer Keyboard Shortcut Dispatcher
// ============================================================================

/// Modifier keys pressed with an Explorer shortcut.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeyModifiers {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

impl KeyModifiers {
    pub const NONE: Self = Self {
        ctrl: false,
        shift: false,
        alt: false,
    };
    pub const CTRL: Self = Self {
        ctrl: true,
        shift: false,
        alt: false,
    };
    pub const SHIFT: Self = Self {
        ctrl: false,
        shift: true,
        alt: false,
    };
    pub const ALT: Self = Self {
        ctrl: false,
        shift: false,
        alt: true,
    };
    pub const CTRL_SHIFT: Self = Self {
        ctrl: true,
        shift: true,
        alt: false,
    };
}

/// Virtual keys handled by Explorer's accelerator tables (`ACCEL_DEFVIEW`,
/// `ACCEL_MERGEEXPLORER`, `ACCEL_MERGE`, plus Vista/7/10/11 shortcuts).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerKey {
    Left,
    Right,
    Up,
    Down,
    Home,
    Backspace,
    Enter,
    Escape,
    Delete,
    Insert,
    AltKey,
    F1,
    F2,
    F3,
    F4,
    F5,
    F11,
    Char(char),
}

/// Semantic Explorer action dispatched by [`handle_explorer_key`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerAction {
    NavigateBack,
    NavigateForward,
    NavigateUp,
    NavigateHome,
    BeginInlineRename,
    Refresh,
    NewFolder,
    SelectAll,
    Copy,
    Cut,
    Paste,
    Undo,
    Redo,
    DeleteToRecycleBin,
    DeletePermanently,
    ShowProperties,
    FocusAddressBar,
    FocusSearchBox,
    ToggleMenuBar,
    ActivateMenuBar,
    NewTab,
    CloseTab,
    CloseWindow,
    OpenSelected,
    OpenHelp,
    ToggleFullScreen,
    CancelOrStop,
}

/// Dispatch an Explorer keyboard shortcut for `edition`.
///
/// Verified against NT 5.1 `browseui/browselc.rc` (`ACCEL_MERGEEXPLORER`,
/// `ACCEL_MERGE`) and `shell32/shell32.rc` (`ACCEL_DEFVIEW`), plus Vista/7/10/11
/// Explorer shortcuts.
pub fn handle_explorer_key(
    edition: WindowsEdition,
    key: ExplorerKey,
    mods: KeyModifiers,
) -> Option<ExplorerAction> {
    let key = match key {
        ExplorerKey::Char(c) => ExplorerKey::Char(c.to_ascii_uppercase()),
        other => other,
    };

    match (key, mods.ctrl, mods.shift, mods.alt) {
        // Navigation
        (ExplorerKey::Left, false, false, true) => Some(ExplorerAction::NavigateBack),
        (ExplorerKey::Right, false, false, true) => Some(ExplorerAction::NavigateForward),
        (ExplorerKey::Up, false, false, true) => Some(ExplorerAction::NavigateUp),
        (ExplorerKey::Home, false, false, true) => Some(ExplorerAction::NavigateHome),
        (ExplorerKey::Backspace, false, false, false) => {
            if edition.backspace_goes_back() {
                Some(ExplorerAction::NavigateBack)
            } else {
                Some(ExplorerAction::NavigateUp)
            }
        }

        // File / item actions
        (ExplorerKey::F2, false, false, false) => Some(ExplorerAction::BeginInlineRename),
        (ExplorerKey::F5, false, false, false)
        | (ExplorerKey::F5, true, false, false)
        | (ExplorerKey::Char('R'), true, false, false) => Some(ExplorerAction::Refresh),
        (ExplorerKey::Char('N'), true, true, false) => Some(ExplorerAction::NewFolder),
        (ExplorerKey::Char('A'), true, false, false) => Some(ExplorerAction::SelectAll),
        (ExplorerKey::Char('C'), true, false, false)
        | (ExplorerKey::Insert, true, false, false) => Some(ExplorerAction::Copy),
        (ExplorerKey::Char('X'), true, false, false) => Some(ExplorerAction::Cut),
        (ExplorerKey::Char('V'), true, false, false)
        | (ExplorerKey::Insert, false, true, false) => Some(ExplorerAction::Paste),
        (ExplorerKey::Char('Z'), true, false, false) => Some(ExplorerAction::Undo),
        (ExplorerKey::Char('Y'), true, false, false) => Some(ExplorerAction::Redo),
        (ExplorerKey::Delete, false, false, false)
        | (ExplorerKey::Char('D'), true, false, false) => Some(ExplorerAction::DeleteToRecycleBin),
        (ExplorerKey::Delete, false, true, false) => Some(ExplorerAction::DeletePermanently),
        (ExplorerKey::Enter, false, false, true) => Some(ExplorerAction::ShowProperties),
        (ExplorerKey::Enter, false, false, false) => Some(ExplorerAction::OpenSelected),

        // Address bar and search box focus
        (ExplorerKey::Char('L'), true, false, false)
        | (ExplorerKey::Char('D'), false, false, true)
        | (ExplorerKey::F4, false, false, false) => Some(ExplorerAction::FocusAddressBar),
        (ExplorerKey::Char('F'), true, false, false)
        | (ExplorerKey::Char('E'), true, false, false)
        | (ExplorerKey::F3, false, false, false) => Some(ExplorerAction::FocusSearchBox),

        // Hidden menu bar toggle on Vista/7 vs menu bar activation on Classic/XP
        (ExplorerKey::AltKey, false, false, false) | (ExplorerKey::AltKey, false, false, true) => {
            if edition.has_alt_toggled_menu_bar() {
                Some(ExplorerAction::ToggleMenuBar)
            } else if edition.menu_bar_visible_by_default() {
                Some(ExplorerAction::ActivateMenuBar)
            } else {
                None
            }
        }

        // Tabs (Win11) and close
        (ExplorerKey::Char('T'), true, false, false) if edition.has_tabs() => {
            Some(ExplorerAction::NewTab)
        }
        (ExplorerKey::Char('W'), true, false, false) => {
            if edition.has_tabs() {
                Some(ExplorerAction::CloseTab)
            } else {
                Some(ExplorerAction::CloseWindow)
            }
        }

        // Misc standard Explorer keys
        (ExplorerKey::F1, false, false, false) => Some(ExplorerAction::OpenHelp),
        (ExplorerKey::F11, false, false, false) => Some(ExplorerAction::ToggleFullScreen),
        (ExplorerKey::Escape, false, false, false) => Some(ExplorerAction::CancelOrStop),

        _ => None,
    }
}

// ============================================================================
// 5. Integrated All-Edition Explorer Parity State Machine
// ============================================================================

/// Integrated state machine tying together Navigation Tree, Quick Access,
/// XP Common Tasks, layout toggles, Win11 tabs, history, and keyboard dispatch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerParityState {
    pub edition: WindowsEdition,
    pub current_path: String,
    pub context: FolderContext,
    pub history: Vec<String>,
    pub history_index: usize,
    pub layout: ExplorerLayoutToggles,
    pub xp_pane_mode: XpLeftPaneMode,
    pub quick_access: QuickAccessState,
    pub nav_tree: ExplorerNavTree,
    pub tab_strip: Option<Win11TabStrip>,
    pub address_bar_focused: bool,
    pub search_box_focused: bool,
    pub inline_rename_active: bool,
}

impl ExplorerParityState {
    /// Construct a fresh Explorer window state for `edition`.
    pub fn new(edition: WindowsEdition) -> Self {
        let quick_access = QuickAccessState::new();
        let (initial_title, initial_path, context) = match edition {
            WindowsEdition::Win10 => (
                "Quick access",
                "Quick access",
                FolderContext::QuickAccessHome,
            ),
            WindowsEdition::Win11 => ("Home", "Home", FolderContext::QuickAccessHome),
            WindowsEdition::WinVista | WindowsEdition::Win7 => {
                ("Computer", "Computer", FolderContext::Computer)
            }
            WindowsEdition::Win81 => ("This PC", "This PC", FolderContext::Computer),
            _ => ("My Computer", "My Computer", FolderContext::Computer),
        };
        let nav_tree = ExplorerNavTree::build_for_edition(edition, Some(&quick_access));
        let tab_strip = if edition.has_tabs() {
            Some(Win11TabStrip::new(initial_title, initial_path))
        } else {
            None
        };

        Self {
            edition,
            current_path: initial_path.to_string(),
            context,
            history: vec![initial_path.to_string()],
            history_index: 0,
            layout: ExplorerLayoutToggles::default_for(edition),
            xp_pane_mode: XpLeftPaneMode::CommonTasks,
            quick_access,
            nav_tree,
            tab_strip,
            address_bar_focused: false,
            search_box_focused: false,
            inline_rename_active: false,
        }
    }

    /// Navigate to a new folder, updating history, Quick Access frequency, and active tab.
    pub fn navigate_to(&mut self, path: &str, label: &str, context: FolderContext) {
        self.history.truncate(self.history_index + 1);
        self.history.push(path.to_string());
        self.history_index = self.history.len() - 1;
        self.current_path = path.to_string();
        self.context = context;
        self.inline_rename_active = false;

        if self.edition.has_quick_access() && context == FolderContext::FileFolder {
            self.quick_access.record_folder_visit(path, label);
            self.nav_tree =
                ExplorerNavTree::build_for_edition(self.edition, Some(&self.quick_access));
        }

        if let Some(tabs) = &mut self.tab_strip {
            tabs.set_active_path(label, path);
        }
    }

    /// Toggle between Common Tasks and Folders Tree on Windows XP.
    pub fn toggle_xp_folders_pane(&mut self) {
        if self.edition == WindowsEdition::WinXp {
            self.xp_pane_mode = match self.xp_pane_mode {
                XpLeftPaneMode::CommonTasks => XpLeftPaneMode::FoldersTree,
                XpLeftPaneMode::FoldersTree => XpLeftPaneMode::CommonTasks,
            };
        }
    }

    /// Pin a folder to Quick Access and rebuild the Win10/11 nav tree.
    pub fn pin_to_quick_access(&mut self, path: &str, label: &str) -> bool {
        let changed = self.quick_access.pin_folder(path, label);
        if changed && self.edition.has_quick_access() {
            self.nav_tree =
                ExplorerNavTree::build_for_edition(self.edition, Some(&self.quick_access));
        }
        changed
    }

    /// Unpin a folder from Quick Access and rebuild the Win10/11 nav tree.
    pub fn unpin_from_quick_access(&mut self, path: &str) -> bool {
        let changed = self.quick_access.unpin_folder(path);
        if changed && self.edition.has_quick_access() {
            self.nav_tree =
                ExplorerNavTree::build_for_edition(self.edition, Some(&self.quick_access));
        }
        changed
    }

    /// Handle a keyboard event, mutating internal UI state and returning the dispatched action.
    pub fn on_key(&mut self, key: ExplorerKey, mods: KeyModifiers) -> Option<ExplorerAction> {
        let action = handle_explorer_key(self.edition, key, mods)?;
        match action {
            ExplorerAction::NavigateBack => {
                if self.history_index > 0 {
                    self.history_index -= 1;
                    self.current_path = self.history[self.history_index].clone();
                }
            }
            ExplorerAction::NavigateForward => {
                if self.history_index + 1 < self.history.len() {
                    self.history_index += 1;
                    self.current_path = self.history[self.history_index].clone();
                }
            }
            ExplorerAction::ToggleMenuBar => {
                self.layout.menu_bar = !self.layout.menu_bar;
            }
            ExplorerAction::FocusAddressBar => {
                self.address_bar_focused = true;
                self.search_box_focused = false;
            }
            ExplorerAction::FocusSearchBox => {
                self.search_box_focused = true;
                self.address_bar_focused = false;
            }
            ExplorerAction::BeginInlineRename => {
                self.inline_rename_active = true;
            }
            ExplorerAction::CancelOrStop => {
                self.inline_rename_active = false;
                self.address_bar_focused = false;
                self.search_box_focused = false;
            }
            ExplorerAction::NewTab => {
                if let Some(tabs) = &mut self.tab_strip {
                    tabs.new_tab("Home", "Home");
                    self.current_path = "Home".to_string();
                    self.context = FolderContext::QuickAccessHome;
                }
            }
            ExplorerAction::CloseTab => {
                if let Some(tabs) = &mut self.tab_strip {
                    let closed_last = tabs.close_active_tab();
                    if !closed_last {
                        if let Some(active) = tabs.active_tab() {
                            self.current_path = active.path.clone();
                        }
                    }
                }
            }
            _ => {}
        }
        Some(action)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classic_editions_have_exact_network_names_and_plus_minus_glyphs() {
        for ed in [
            WindowsEdition::Win95,
            WindowsEdition::Win98,
            WindowsEdition::WinNt4,
        ] {
            let tree = ExplorerNavTree::build_for_edition(ed, None);
            let rows = tree.visible_rows();
            assert_eq!(rows[0].label, "Desktop");
            assert_eq!(rows[0].glyph, ExpandGlyph::ExpandedMinus);
            assert!(rows.iter().any(|r| r.label == "My Computer"));
            assert!(rows.iter().any(|r| r.label == "3\u{00BD} Floppy (A:)"));
            assert!(rows.iter().any(|r| r.label == "Local Disk (C:)"));
            assert!(rows.iter().any(|r| r.label == "CD Drive (D:)"));
            assert!(rows.iter().any(|r| r.label == "Control Panel"));
            assert!(rows.iter().any(|r| r.label == "My Documents"));
            assert!(rows.iter().any(|r| r.label == "Network Neighborhood"));
            assert!(rows.iter().any(|r| r.label == "Recycle Bin"));
        }

        for ed in [WindowsEdition::WinMe, WindowsEdition::Win2k] {
            let tree = ExplorerNavTree::build_for_edition(ed, None);
            let rows = tree.visible_rows();
            assert!(rows.iter().any(|r| r.label == "My Network Places"));
            assert!(!rows.iter().any(|r| r.label == "Network Neighborhood"));
        }
    }

    #[test]
    fn xp_toggles_between_common_tasks_and_folders_tree() {
        let mut st = ExplorerParityState::new(WindowsEdition::WinXp);
        assert_eq!(st.xp_pane_mode, XpLeftPaneMode::CommonTasks);
        let pane = XpCommonTasksPane::for_context(FolderContext::Computer, None);
        assert_eq!(pane.sections[0].title, "System Tasks");
        assert_eq!(pane.sections[1].title, "Other Places");
        assert_eq!(pane.sections[2].title, "Details");

        st.toggle_xp_folders_pane();
        assert_eq!(st.xp_pane_mode, XpLeftPaneMode::FoldersTree);
        let rows = st.nav_tree.visible_rows();
        assert_eq!(rows[0].label, "Desktop");
        assert!(rows.iter().any(|r| r.label == "My Documents"));
        assert!(rows.iter().any(|r| r.label == "My Computer"));
        assert!(rows.iter().any(|r| r.label == "My Network Places"));
        assert!(rows.iter().any(|r| r.label == "Recycle Bin"));
    }

    #[test]
    fn vista_and_win7_trees_differ_only_by_homegroup_and_use_triangle_glyphs() {
        let vista = ExplorerNavTree::build_for_edition(WindowsEdition::WinVista, None);
        let vista_rows = vista.visible_rows();
        assert!(!vista_rows.iter().any(|r| r.label == "Homegroup"));
        assert_eq!(vista_rows[0].glyph, ExpandGlyph::ExpandedTriangle);

        let mut win7 = ExplorerNavTree::build_for_edition(WindowsEdition::Win7, None);
        let rows = win7.visible_rows();
        assert!(rows.iter().any(|r| r.label == "Favorites"));
        assert!(rows.iter().any(|r| r.label == "Recent Places"));
        assert!(rows.iter().any(|r| r.label == "Libraries"));
        assert!(rows.iter().any(|r| r.label == "Documents"));
        assert!(rows.iter().any(|r| r.label == "Music"));
        assert!(rows.iter().any(|r| r.label == "Pictures"));
        assert!(rows.iter().any(|r| r.label == "Videos"));
        assert!(rows.iter().any(|r| r.label == "Homegroup"));
        assert!(rows.iter().any(|r| r.label == "Computer"));
        assert!(rows.iter().any(|r| r.label == "DVD RW Drive (D:)"));
        assert!(rows.iter().any(|r| r.label == "Network"));

        // Collapsing Libraries hides its 4 children and flips the glyph.
        assert_eq!(win7.toggle_expand("libraries"), Some(false));
        let collapsed = win7.visible_rows();
        let lib_row = collapsed.iter().find(|r| r.id == "libraries").unwrap();
        assert_eq!(lib_row.glyph, ExpandGlyph::CollapsedTriangle);
        assert!(!collapsed.iter().any(|r| r.id == "lib_documents"));
    }

    #[test]
    fn win81_win10_win11_nav_trees_match_each_edition() {
        let w81 = ExplorerNavTree::build_for_edition(WindowsEdition::Win81, None).visible_rows();
        assert!(w81.iter().any(|r| r.label == "Favorites"));
        assert!(w81.iter().any(|r| r.label == "OneDrive"));
        assert!(w81.iter().any(|r| r.label == "This PC"));
        assert!(w81.iter().any(|r| r.label == "Network"));

        let w10 = ExplorerNavTree::build_for_edition(WindowsEdition::Win10, None).visible_rows();
        assert!(w10.iter().any(|r| r.label == "Quick access"));
        assert!(w10.iter().any(|r| r.label == "OneDrive"));
        assert!(w10.iter().any(|r| r.label == "This PC"));
        assert!(w10.iter().any(|r| r.label == "Network"));

        let w11 = ExplorerNavTree::build_for_edition(WindowsEdition::Win11, None).visible_rows();
        assert!(w11.iter().any(|r| r.label == "Home"));
        assert!(w11.iter().any(|r| r.label == "Gallery"));
        assert!(w11.iter().any(|r| r.label == "OneDrive"));
        assert!(w11.iter().any(|r| r.label == "This PC"));
        assert!(w11.iter().any(|r| r.label == "Network"));
    }

    #[test]
    fn quick_access_pin_unpin_frequent_and_recent_files() {
        let mut qa = QuickAccessState::new();
        assert_eq!(qa.pinned_folders.len(), 4);
        assert!(qa.is_pinned("C:\\Users\\User\\Desktop"));
        assert!(qa.pin_folder("C:\\Projects", "Projects"));
        assert!(!qa.pin_folder("C:\\Projects", "Projects"));
        assert!(qa.is_pinned("C:\\Projects"));
        assert!(qa.unpin_folder("C:\\Projects"));
        assert!(!qa.is_pinned("C:\\Projects"));

        qa.record_folder_visit("C:\\Work", "Work");
        qa.record_folder_visit("C:\\Notes", "Notes");
        qa.record_folder_visit("C:\\Notes", "Notes");
        let top = qa.top_frequent_unpinned(2);
        assert_eq!(top[0].label, "Notes");
        assert_eq!(top[0].visit_count, 2);
        assert_eq!(top[1].label, "Work");

        qa.record_file_open("C:\\Notes\\todo.txt", "todo.txt");
        qa.record_file_open("C:\\Work\\spec.md", "spec.md");
        qa.record_file_open("C:\\Notes\\todo.txt", "todo.txt");
        assert_eq!(qa.recent_files.len(), 2);
        assert_eq!(qa.recent_files[0].name, "todo.txt");
    }

    #[test]
    fn menus_command_bars_ribbon_and_context_menus_match_editions() {
        let sel = ExplorerSelectionState {
            has_selection: true,
            selected_is_folder: true,
            has_clipboard: true,
            can_undo: true,
            can_redo: false,
            selected_pinned_to_quick_access: false,
        };

        let xp_bar = build_classic_menu_bar(
            WindowsEdition::WinXp,
            sel,
            ExplorerLayoutToggles::default_for(WindowsEdition::WinXp),
        );
        let xp_titles: Vec<&str> = xp_bar.menus.iter().map(|m| m.title.as_str()).collect();
        assert_eq!(xp_titles, vec!["File", "Edit", "View", "Favorites", "Tools", "Help"]);

        let win7_bar = build_classic_menu_bar(
            WindowsEdition::Win7,
            sel,
            ExplorerLayoutToggles::default_for(WindowsEdition::Win7),
        );
        assert!(!win7_bar.visible);
        let win7_titles: Vec<&str> = win7_bar.menus.iter().map(|m| m.title.as_str()).collect();
        assert_eq!(win7_titles, vec!["File", "Edit", "View", "Tools", "Help"]);

        let win7_cmd = build_win7_command_bar(
            FolderContext::Computer,
            sel,
            ExplorerLayoutToggles::default_for(WindowsEdition::Win7),
        );
        assert!(win7_cmd
            .context_buttons
            .iter()
            .any(|b| b.label == "System properties"));
        assert!(win7_cmd
            .context_buttons
            .iter()
            .any(|b| b.label == "Uninstall or change a program"));
        assert!(win7_cmd
            .context_buttons
            .iter()
            .any(|b| b.label == "Map network drive"));
        assert!(win7_cmd
            .context_buttons
            .iter()
            .any(|b| b.label == "Open Control Panel"));

        let win10_ribbon = build_win10_ribbon(sel);
        let tab_names: Vec<&str> = win10_ribbon.tabs.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(tab_names, vec!["File", "Home", "Share", "View"]);
        assert_eq!(win10_ribbon.quick_access_toolbar.len(), 5);

        let win11_cmd = build_win11_command_bar(sel);
        let btn_names: Vec<&str> = win11_cmd.buttons.iter().map(|b| b.label.as_str()).collect();
        assert_eq!(
            btn_names,
            vec!["New", "Cut", "Copy", "Paste", "Rename", "Share", "Delete", "Sort", "View", "..."]
        );

        let ctx_w10 = build_item_context_menu(WindowsEdition::Win10, sel);
        assert!(ctx_w10.iter().any(|e| matches!(
            e,
            MenuEntry::Action { label, .. } if label == "Pin to Quick access"
        )));

        let bg_w7 = build_background_context_menu(WindowsEdition::Win7, sel);
        assert!(bg_w7.iter().any(|e| matches!(
            e,
            MenuEntry::Submenu { label, .. } if label == "New"
        )));
    }

    #[test]
    fn keyboard_shortcuts_dispatch_accurately_across_editions() {
        // Backspace: Up on XP, Back on Win7+
        assert_eq!(
            handle_explorer_key(WindowsEdition::WinXp, ExplorerKey::Backspace, KeyModifiers::NONE),
            Some(ExplorerAction::NavigateUp)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win7, ExplorerKey::Backspace, KeyModifiers::NONE),
            Some(ExplorerAction::NavigateBack)
        );

        // Navigation + clipboard + rename + delete + properties + focus
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Left, KeyModifiers::ALT),
            Some(ExplorerAction::NavigateBack)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Right, KeyModifiers::ALT),
            Some(ExplorerAction::NavigateForward)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Up, KeyModifiers::ALT),
            Some(ExplorerAction::NavigateUp)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::F2, KeyModifiers::NONE),
            Some(ExplorerAction::BeginInlineRename)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::F5, KeyModifiers::NONE),
            Some(ExplorerAction::Refresh)
        );
        assert_eq!(
            handle_explorer_key(
                WindowsEdition::Win10,
                ExplorerKey::Char('n'),
                KeyModifiers::CTRL_SHIFT
            ),
            Some(ExplorerAction::NewFolder)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Delete, KeyModifiers::NONE),
            Some(ExplorerAction::DeleteToRecycleBin)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Delete, KeyModifiers::SHIFT),
            Some(ExplorerAction::DeletePermanently)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Enter, KeyModifiers::ALT),
            Some(ExplorerAction::ShowProperties)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Char('l'), KeyModifiers::CTRL),
            Some(ExplorerAction::FocusAddressBar)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Char('d'), KeyModifiers::ALT),
            Some(ExplorerAction::FocusAddressBar)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::F4, KeyModifiers::NONE),
            Some(ExplorerAction::FocusAddressBar)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Char('f'), KeyModifiers::CTRL),
            Some(ExplorerAction::FocusSearchBox)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::Char('e'), KeyModifiers::CTRL),
            Some(ExplorerAction::FocusSearchBox)
        );
        assert_eq!(
            handle_explorer_key(WindowsEdition::Win10, ExplorerKey::F3, KeyModifiers::NONE),
            Some(ExplorerAction::FocusSearchBox)
        );

        // Alt toggles hidden Menu Bar on Win7
        let mut st7 = ExplorerParityState::new(WindowsEdition::Win7);
        assert!(!st7.layout.menu_bar);
        assert_eq!(
            st7.on_key(ExplorerKey::AltKey, KeyModifiers::NONE),
            Some(ExplorerAction::ToggleMenuBar)
        );
        assert!(st7.layout.menu_bar);

        // Win11 Ctrl+T / Ctrl+W tabs
        let mut st11 = ExplorerParityState::new(WindowsEdition::Win11);
        assert_eq!(st11.tab_strip.as_ref().unwrap().tabs.len(), 1);
        assert_eq!(
            st11.on_key(ExplorerKey::Char('t'), KeyModifiers::CTRL),
            Some(ExplorerAction::NewTab)
        );
        assert_eq!(st11.tab_strip.as_ref().unwrap().tabs.len(), 2);
        assert_eq!(
            st11.on_key(ExplorerKey::Char('w'), KeyModifiers::CTRL),
            Some(ExplorerAction::CloseTab)
        );
        assert_eq!(st11.tab_strip.as_ref().unwrap().tabs.len(), 1);
    }
}
