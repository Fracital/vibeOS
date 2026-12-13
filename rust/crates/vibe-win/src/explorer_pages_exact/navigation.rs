//! Breadcrumb Address Bar, raw path parsing, parent hierarchy, Navigation Tree
//! Pane across all Windows editions, and Windows XP Common Tasks left pane.

use std::collections::BTreeSet;

use super::control_panel::{categories_for_edition, find_category};
use super::pages::page_title;
use super::types::{
    normalize_win_path, parent_win_path, ExplorerPageKind, IconKind, LibraryKind, UserFolderKind,
    WindowsEdition,
};
use super::vfs_shell::ShellModel;

/// An entry in a breadcrumb segment's chevron dropdown menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BreadcrumbSibling {
    pub label: String,
    pub page: ExplorerPageKind,
    pub icon: IconKind,
}

/// One clickable segment in the Vista+ Breadcrumb Address Bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BreadcrumbSegment {
    pub label: String,
    pub page: ExplorerPageKind,
    pub icon: IconKind,
    pub siblings: Vec<BreadcrumbSibling>,
}

/// Full state of the Explorer Address Bar and Search Box.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddressBarState {
    pub segments: Vec<BreadcrumbSegment>,
    pub raw_path: String,
    pub edit_mode: bool,
    pub edit_buffer: String,
    pub open_dropdown_index: Option<usize>,
    pub search_placeholder: String,
    pub search_query: String,
}

/// A single row in the Explorer Navigation Tree Pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NavTreeNode {
    pub id: String,
    pub label: String,
    pub icon: IconKind,
    pub target: ExplorerPageKind,
    pub depth: u8,
    pub expanded: bool,
    pub has_children: bool,
    pub selected: bool,
}

/// An action link inside a Windows XP Common Tasks box.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpTaskItem {
    pub label: String,
    pub icon: IconKind,
    pub target_page: Option<ExplorerPageKind>,
}

/// A collapsible blue section in the Windows XP Common Tasks left pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpTaskSection {
    pub title: String,
    pub tasks: Vec<XpTaskItem>,
    pub collapsed: bool,
}

/// Left pane content for the active Explorer window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LeftPaneView {
    XpCommonTasks(Vec<XpTaskSection>),
    FoldersTree(Vec<NavTreeNode>),
    Hidden,
}

/// Compute the logical parent page for "Up" (`Alt+Up`) navigation.
pub fn parent_page(page: &ExplorerPageKind) -> Option<ExplorerPageKind> {
    match page {
        ExplorerPageKind::Desktop => None,
        ExplorerPageKind::Computer
        | ExplorerPageKind::QuickAccess
        | ExplorerPageKind::Gallery
        | ExplorerPageKind::Libraries
        | ExplorerPageKind::RecycleBin
        | ExplorerPageKind::ControlPanel
        | ExplorerPageKind::Network
        | ExplorerPageKind::UserProfile(_) => Some(ExplorerPageKind::Desktop),
        ExplorerPageKind::Library(_) => Some(ExplorerPageKind::Libraries),
        ExplorerPageKind::ControlPanelCategory(_) => Some(ExplorerPageKind::ControlPanel),
        ExplorerPageKind::Filesystem(path) => match parent_win_path(path) {
            Some(parent) => Some(ExplorerPageKind::Filesystem(parent)),
            None => Some(ExplorerPageKind::Computer),
        },
        ExplorerPageKind::SearchResults { scope, .. } => Some((**scope).clone()),
    }
}

/// Compute the raw editable address bar string for any page.
pub fn raw_address_for_page(
    edition: WindowsEdition,
    page: &ExplorerPageKind,
    model: &ShellModel,
) -> String {
    match page {
        ExplorerPageKind::Filesystem(path) => normalize_win_path(path),
        ExplorerPageKind::UserProfile(kind) => kind.fs_path(edition),
        ExplorerPageKind::ControlPanel => "Control Panel".to_string(),
        ExplorerPageKind::ControlPanelCategory(cat_id) => {
            let cat_name = find_category(edition, *cat_id)
                .map(|c| c.title)
                .unwrap_or("Category");
            format!("Control Panel\\{}", cat_name)
        }
        ExplorerPageKind::SearchResults { query, .. } => format!("search-ms:query={}", query),
        _ => page_title(edition, page, model),
    }
}

/// Build the segmented breadcrumb address bar state for `page`.
pub fn build_address_bar(
    edition: WindowsEdition,
    page: &ExplorerPageKind,
    model: &ShellModel,
    search_query: &str,
) -> AddressBarState {
    let mut segments = Vec::new();

    // Desktop root segment is always first in Windows breadcrumb hierarchy
    let desktop_siblings = desktop_dropdown_siblings(edition, model);
    segments.push(BreadcrumbSegment {
        label: "Desktop".to_string(),
        page: ExplorerPageKind::Desktop,
        icon: IconKind::FolderDesktop,
        siblings: desktop_siblings,
    });

    match page {
        ExplorerPageKind::Desktop => {}
        ExplorerPageKind::Computer => {
            segments.push(BreadcrumbSegment {
                label: edition.computer_label().to_string(),
                page: ExplorerPageKind::Computer,
                icon: IconKind::Computer,
                siblings: computer_dropdown_siblings(edition, model),
            });
        }
        ExplorerPageKind::QuickAccess => {
            segments.push(BreadcrumbSegment {
                label: edition.quick_access_label().to_string(),
                page: ExplorerPageKind::QuickAccess,
                icon: if edition == WindowsEdition::Win11 {
                    IconKind::Home
                } else {
                    IconKind::QuickAccess
                },
                siblings: Vec::new(),
            });
        }
        ExplorerPageKind::Gallery => {
            segments.push(BreadcrumbSegment {
                label: "Gallery".to_string(),
                page: ExplorerPageKind::Gallery,
                icon: IconKind::Gallery,
                siblings: Vec::new(),
            });
        }
        ExplorerPageKind::Libraries => {
            segments.push(BreadcrumbSegment {
                label: "Libraries".to_string(),
                page: ExplorerPageKind::Libraries,
                icon: IconKind::Library,
                siblings: library_dropdown_siblings(),
            });
        }
        ExplorerPageKind::Library(kind) => {
            segments.push(BreadcrumbSegment {
                label: "Libraries".to_string(),
                page: ExplorerPageKind::Libraries,
                icon: IconKind::Library,
                siblings: library_dropdown_siblings(),
            });
            segments.push(BreadcrumbSegment {
                label: kind.label().to_string(),
                page: ExplorerPageKind::Library(*kind),
                icon: kind.icon(),
                siblings: dir_dropdown_siblings(&model.library_path(*kind), model),
            });
        }
        ExplorerPageKind::RecycleBin => {
            segments.push(BreadcrumbSegment {
                label: "Recycle Bin".to_string(),
                page: ExplorerPageKind::RecycleBin,
                icon: model.recycle_bin_icon(),
                siblings: Vec::new(),
            });
        }
        ExplorerPageKind::ControlPanel => {
            segments.push(BreadcrumbSegment {
                label: "Control Panel".to_string(),
                page: ExplorerPageKind::ControlPanel,
                icon: IconKind::ControlPanel,
                siblings: control_panel_dropdown_siblings(edition),
            });
        }
        ExplorerPageKind::ControlPanelCategory(cat_id) => {
            segments.push(BreadcrumbSegment {
                label: "Control Panel".to_string(),
                page: ExplorerPageKind::ControlPanel,
                icon: IconKind::ControlPanel,
                siblings: control_panel_dropdown_siblings(edition),
            });
            let title = find_category(edition, *cat_id)
                .map(|c| c.title.to_string())
                .unwrap_or_else(|| "Category".to_string());
            segments.push(BreadcrumbSegment {
                label: title,
                page: ExplorerPageKind::ControlPanelCategory(*cat_id),
                icon: IconKind::ControlPanelApplet,
                siblings: Vec::new(),
            });
        }
        ExplorerPageKind::Network => {
            segments.push(BreadcrumbSegment {
                label: edition.network_label().to_string(),
                page: ExplorerPageKind::Network,
                icon: IconKind::Network,
                siblings: Vec::new(),
            });
        }
        ExplorerPageKind::UserProfile(kind) => {
            segments.push(BreadcrumbSegment {
                label: edition.computer_label().to_string(),
                page: ExplorerPageKind::Computer,
                icon: IconKind::Computer,
                siblings: computer_dropdown_siblings(edition, model),
            });
            let path = kind.fs_path(edition);
            segments.push(BreadcrumbSegment {
                label: kind.label(edition).to_string(),
                page: ExplorerPageKind::UserProfile(*kind),
                icon: kind.icon(),
                siblings: dir_dropdown_siblings(&path, model),
            });
        }
        ExplorerPageKind::Filesystem(path) => {
            segments.push(BreadcrumbSegment {
                label: edition.computer_label().to_string(),
                page: ExplorerPageKind::Computer,
                icon: IconKind::Computer,
                siblings: computer_dropdown_siblings(edition, model),
            });
            let norm = normalize_win_path(path);
            let mut chain: Vec<String> = Vec::new();
            let mut cursor = Some(norm);
            while let Some(cur) = cursor {
                chain.push(cur.clone());
                cursor = parent_win_path(&cur);
            }
            chain.reverse();
            for dir_path in chain {
                let label = page_title(
                    edition,
                    &ExplorerPageKind::Filesystem(dir_path.clone()),
                    model,
                );
                let icon = if dir_path.len() == 3 && dir_path.ends_with(":\\") {
                    let letter = dir_path.chars().next().unwrap_or('C');
                    model
                        .drive_by_letter(letter)
                        .map(|d| d.kind.icon(d.is_system_drive))
                        .unwrap_or(IconKind::HardDrive)
                } else {
                    IconKind::Folder
                };
                segments.push(BreadcrumbSegment {
                    label,
                    page: ExplorerPageKind::Filesystem(dir_path.clone()),
                    icon,
                    siblings: dir_dropdown_siblings(&dir_path, model),
                });
            }
        }
        ExplorerPageKind::SearchResults { scope, query } => {
            let scope_bar = build_address_bar(edition, scope, model, "");
            segments = scope_bar.segments;
            segments.push(BreadcrumbSegment {
                label: format!("Search Results in {}", page_title(edition, scope, model)),
                page: ExplorerPageKind::SearchResults {
                    scope: scope.clone(),
                    query: query.clone(),
                },
                icon: IconKind::Folder,
                siblings: Vec::new(),
            });
        }
    }

    let raw_path = raw_address_for_page(edition, page, model);
    let search_placeholder = match page {
        ExplorerPageKind::SearchResults { scope, .. } => {
            format!("Search {}", page_title(edition, scope, model))
        }
        _ => format!("Search {}", page_title(edition, page, model)),
    };

    AddressBarState {
        segments,
        raw_path: raw_path.clone(),
        edit_mode: false,
        edit_buffer: raw_path,
        open_dropdown_index: None,
        search_placeholder,
        search_query: search_query.to_string(),
    }
}

fn desktop_dropdown_siblings(
    edition: WindowsEdition,
    model: &ShellModel,
) -> Vec<BreadcrumbSibling> {
    let mut out = Vec::new();
    if edition.has_quick_access() {
        out.push(BreadcrumbSibling {
            label: edition.quick_access_label().to_string(),
            page: ExplorerPageKind::QuickAccess,
            icon: if edition == WindowsEdition::Win11 {
                IconKind::Home
            } else {
                IconKind::QuickAccess
            },
        });
    }
    if edition.has_libraries() {
        out.push(BreadcrumbSibling {
            label: "Libraries".to_string(),
            page: ExplorerPageKind::Libraries,
            icon: IconKind::Library,
        });
    }
    out.push(BreadcrumbSibling {
        label: edition.computer_label().to_string(),
        page: ExplorerPageKind::Computer,
        icon: IconKind::Computer,
    });
    out.push(BreadcrumbSibling {
        label: edition.network_label().to_string(),
        page: ExplorerPageKind::Network,
        icon: IconKind::Network,
    });
    out.push(BreadcrumbSibling {
        label: "Control Panel".to_string(),
        page: ExplorerPageKind::ControlPanel,
        icon: IconKind::ControlPanel,
    });
    out.push(BreadcrumbSibling {
        label: "Recycle Bin".to_string(),
        page: ExplorerPageKind::RecycleBin,
        icon: model.recycle_bin_icon(),
    });
    out
}

fn computer_dropdown_siblings(
    edition: WindowsEdition,
    model: &ShellModel,
) -> Vec<BreadcrumbSibling> {
    let mut out = Vec::new();
    if edition >= WindowsEdition::Win81 {
        for folder in UserFolderKind::this_pc_folders() {
            out.push(BreadcrumbSibling {
                label: folder.label(edition).to_string(),
                page: ExplorerPageKind::UserProfile(*folder),
                icon: folder.icon(),
            });
        }
    }
    for drive in &model.drives {
        out.push(BreadcrumbSibling {
            label: drive.display_name.clone(),
            page: ExplorerPageKind::Filesystem(drive.root_path()),
            icon: drive.kind.icon(drive.is_system_drive),
        });
    }
    out
}

fn library_dropdown_siblings() -> Vec<BreadcrumbSibling> {
    LibraryKind::all()
        .iter()
        .map(|k| BreadcrumbSibling {
            label: k.label().to_string(),
            page: ExplorerPageKind::Library(*k),
            icon: k.icon(),
        })
        .collect()
}

fn control_panel_dropdown_siblings(edition: WindowsEdition) -> Vec<BreadcrumbSibling> {
    categories_for_edition(edition)
        .into_iter()
        .map(|c| BreadcrumbSibling {
            label: c.title.to_string(),
            page: ExplorerPageKind::ControlPanelCategory(c.id),
            icon: c.icon,
        })
        .collect()
}

fn dir_dropdown_siblings(dir_path: &str, model: &ShellModel) -> Vec<BreadcrumbSibling> {
    let mut dirs: Vec<BreadcrumbSibling> = model
        .list_dir(dir_path, false)
        .into_iter()
        .filter(|e| e.is_dir)
        .map(|e| BreadcrumbSibling {
            label: e.name,
            page: ExplorerPageKind::Filesystem(e.path),
            icon: IconKind::Folder,
        })
        .collect();
    dirs.sort_by(|a, b| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase()));
    dirs
}

/// Parse user-typed text from the Address Bar into a target `ExplorerPageKind`.
pub fn parse_address_input(
    edition: WindowsEdition,
    raw: &str,
    model: &ShellModel,
) -> Option<ExplorerPageKind> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    match lower.as_str() {
        "desktop" | "shell:desktop" => return Some(ExplorerPageKind::Desktop),
        "my computer" | "computer" | "this pc" | "shell:mycomputerfolder" => {
            return Some(ExplorerPageKind::Computer);
        }
        "quick access" | "home" => return Some(ExplorerPageKind::QuickAccess),
        "gallery" => return Some(ExplorerPageKind::Gallery),
        "libraries" => return Some(ExplorerPageKind::Libraries),
        "recycle bin" | "shell:recyclebinfolder" => return Some(ExplorerPageKind::RecycleBin),
        "control panel" | "control" | "shell:controlpanelfolder" => {
            return Some(ExplorerPageKind::ControlPanel);
        }
        "network" | "network neighborhood" | "my network places" => {
            return Some(ExplorerPageKind::Network);
        }
        "documents" | "my documents" => {
            return Some(ExplorerPageKind::UserProfile(UserFolderKind::Documents));
        }
        "downloads" => return Some(ExplorerPageKind::UserProfile(UserFolderKind::Downloads)),
        "pictures" | "my pictures" => {
            return Some(ExplorerPageKind::UserProfile(UserFolderKind::Pictures));
        }
        "music" | "my music" => {
            return Some(ExplorerPageKind::UserProfile(UserFolderKind::Music));
        }
        "videos" => return Some(ExplorerPageKind::UserProfile(UserFolderKind::Videos)),
        "favorites" => return Some(ExplorerPageKind::UserProfile(UserFolderKind::Favorites)),
        _ => {}
    }

    // Check Control Panel\<Category>
    if let Some(rest) = lower.strip_prefix("control panel\\") {
        for cat in categories_for_edition(edition) {
            if cat.title.to_ascii_lowercase() == rest {
                return Some(ExplorerPageKind::ControlPanelCategory(cat.id));
            }
        }
    }

    // Filesystem path
    let norm = normalize_win_path(trimmed);
    if model.dir_exists(&norm) {
        return Some(ExplorerPageKind::Filesystem(norm));
    }
    None
}

/// Default expanded navigation tree node IDs for a given edition.
pub fn default_expanded_nodes(edition: WindowsEdition) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => {
            set.insert("nav:desktop".to_string());
            set.insert("nav:computer".to_string());
        }
        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            set.insert("nav:favorites".to_string());
            set.insert("nav:libraries".to_string());
            set.insert("nav:computer".to_string());
        }
        WindowsEdition::Win81 => {
            set.insert("nav:favorites".to_string());
            set.insert("nav:computer".to_string());
        }
        WindowsEdition::Win10 => {
            set.insert("nav:quick_access".to_string());
            set.insert("nav:computer".to_string());
        }
        WindowsEdition::Win11 => {
            set.insert("nav:computer".to_string());
        }
    }
    set
}

/// Build the left pane (XP Common Tasks or edition-authentic Folders Navigation Tree).
pub fn build_left_pane(
    edition: WindowsEdition,
    current_page: &ExplorerPageKind,
    model: &ShellModel,
    expanded_nodes: &BTreeSet<String>,
    show_nav_pane: bool,
    xp_folders_bar_active: bool,
) -> LeftPaneView {
    if !show_nav_pane {
        return LeftPaneView::Hidden;
    }
    if edition.has_xp_common_tasks() && !xp_folders_bar_active {
        return LeftPaneView::XpCommonTasks(build_xp_common_tasks(edition, current_page, model));
    }
    LeftPaneView::FoldersTree(build_nav_tree(edition, current_page, model, expanded_nodes))
}

fn build_xp_common_tasks(
    edition: WindowsEdition,
    current_page: &ExplorerPageKind,
    model: &ShellModel,
) -> Vec<XpTaskSection> {
    let primary_section = match current_page {
        ExplorerPageKind::Computer => XpTaskSection {
            title: "System Tasks".to_string(),
            tasks: vec![
                XpTaskItem {
                    label: "View system information".to_string(),
                    icon: IconKind::Computer,
                    target_page: Some(ExplorerPageKind::ControlPanel),
                },
                XpTaskItem {
                    label: "Add or remove programs".to_string(),
                    icon: IconKind::ControlPanelApplet,
                    target_page: Some(ExplorerPageKind::ControlPanel),
                },
                XpTaskItem {
                    label: "Change a setting".to_string(),
                    icon: IconKind::ControlPanel,
                    target_page: Some(ExplorerPageKind::ControlPanel),
                },
            ],
            collapsed: false,
        },
        ExplorerPageKind::RecycleBin => XpTaskSection {
            title: "Recycle Bin Tasks".to_string(),
            tasks: vec![
                XpTaskItem {
                    label: "Empty the Recycle Bin".to_string(),
                    icon: IconKind::RecycleBinEmpty,
                    target_page: None,
                },
                XpTaskItem {
                    label: "Restore all items".to_string(),
                    icon: IconKind::RecycleBinFull,
                    target_page: None,
                },
            ],
            collapsed: false,
        },
        ExplorerPageKind::ControlPanel | ExplorerPageKind::ControlPanelCategory(_) => {
            XpTaskSection {
                title: "Control Panel".to_string(),
                tasks: vec![
                    XpTaskItem {
                        label: "Switch to Classic View".to_string(),
                        icon: IconKind::ControlPanel,
                        target_page: None,
                    },
                    XpTaskItem {
                        label: "Windows Update".to_string(),
                        icon: IconKind::ControlPanelApplet,
                        target_page: None,
                    },
                ],
                collapsed: false,
            }
        }
        _ => XpTaskSection {
            title: "File and Folder Tasks".to_string(),
            tasks: vec![
                XpTaskItem {
                    label: "Make a new folder".to_string(),
                    icon: IconKind::Folder,
                    target_page: None,
                },
                XpTaskItem {
                    label: "Publish this folder to the Web".to_string(),
                    icon: IconKind::Network,
                    target_page: None,
                },
                XpTaskItem {
                    label: "Share this folder".to_string(),
                    icon: IconKind::Folder,
                    target_page: None,
                },
            ],
            collapsed: false,
        },
    };

    let other_places = XpTaskSection {
        title: "Other Places".to_string(),
        tasks: vec![
            XpTaskItem {
                label: edition.network_label().to_string(),
                icon: IconKind::Network,
                target_page: Some(ExplorerPageKind::Network),
            },
            XpTaskItem {
                label: edition.documents_label().to_string(),
                icon: IconKind::FolderDocuments,
                target_page: Some(ExplorerPageKind::UserProfile(UserFolderKind::Documents)),
            },
            XpTaskItem {
                label: edition.computer_label().to_string(),
                icon: IconKind::Computer,
                target_page: Some(ExplorerPageKind::Computer),
            },
            XpTaskItem {
                label: "Control Panel".to_string(),
                icon: IconKind::ControlPanel,
                target_page: Some(ExplorerPageKind::ControlPanel),
            },
        ],
        collapsed: false,
    };

    let details = XpTaskSection {
        title: "Details".to_string(),
        tasks: vec![XpTaskItem {
            label: page_title(edition, current_page, model),
            icon: IconKind::Folder,
            target_page: None,
        }],
        collapsed: false,
    };

    vec![primary_section, other_places, details]
}

fn build_nav_tree(
    edition: WindowsEdition,
    current_page: &ExplorerPageKind,
    model: &ShellModel,
    expanded: &BTreeSet<String>,
) -> Vec<NavTreeNode> {
    let mut nodes = Vec::new();
    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000
        | WindowsEdition::WinXp => {
            let desktop_exp = expanded.contains("nav:desktop");
            nodes.push(NavTreeNode {
                id: "nav:desktop".to_string(),
                label: "Desktop".to_string(),
                icon: IconKind::FolderDesktop,
                target: ExplorerPageKind::Desktop,
                depth: 0,
                expanded: desktop_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::Desktop,
            });
            if desktop_exp {
                let docs_target = ExplorerPageKind::UserProfile(UserFolderKind::Documents);
                nodes.push(NavTreeNode {
                    id: "nav:documents".to_string(),
                    label: edition.documents_label().to_string(),
                    icon: IconKind::FolderDocuments,
                    target: docs_target.clone(),
                    depth: 1,
                    expanded: false,
                    has_children: true,
                    selected: *current_page == docs_target,
                });
                let comp_exp = expanded.contains("nav:computer");
                nodes.push(NavTreeNode {
                    id: "nav:computer".to_string(),
                    label: edition.computer_label().to_string(),
                    icon: IconKind::Computer,
                    target: ExplorerPageKind::Computer,
                    depth: 1,
                    expanded: comp_exp,
                    has_children: true,
                    selected: *current_page == ExplorerPageKind::Computer,
                });
                if comp_exp {
                    push_drive_nodes(&mut nodes, model, current_page, 2);
                }
                nodes.push(NavTreeNode {
                    id: "nav:network".to_string(),
                    label: edition.network_label().to_string(),
                    icon: IconKind::Network,
                    target: ExplorerPageKind::Network,
                    depth: 1,
                    expanded: false,
                    has_children: false,
                    selected: *current_page == ExplorerPageKind::Network,
                });
                nodes.push(NavTreeNode {
                    id: "nav:recycle_bin".to_string(),
                    label: "Recycle Bin".to_string(),
                    icon: model.recycle_bin_icon(),
                    target: ExplorerPageKind::RecycleBin,
                    depth: 1,
                    expanded: false,
                    has_children: false,
                    selected: *current_page == ExplorerPageKind::RecycleBin,
                });
                nodes.push(NavTreeNode {
                    id: "nav:control_panel".to_string(),
                    label: "Control Panel".to_string(),
                    icon: IconKind::ControlPanel,
                    target: ExplorerPageKind::ControlPanel,
                    depth: 1,
                    expanded: false,
                    has_children: false,
                    selected: *current_page == ExplorerPageKind::ControlPanel,
                });
            }
        }
        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            // Favorites
            let fav_exp = expanded.contains("nav:favorites");
            nodes.push(NavTreeNode {
                id: "nav:favorites".to_string(),
                label: "Favorites".to_string(),
                icon: IconKind::FolderFavorites,
                target: ExplorerPageKind::UserProfile(UserFolderKind::Favorites),
                depth: 0,
                expanded: fav_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::UserProfile(UserFolderKind::Favorites),
            });
            if fav_exp {
                for folder in [UserFolderKind::Desktop, UserFolderKind::Downloads] {
                    let target = ExplorerPageKind::UserProfile(folder);
                    nodes.push(NavTreeNode {
                        id: format!("nav:fav:{:?}", folder),
                        label: folder.label(edition).to_string(),
                        icon: folder.icon(),
                        target: target.clone(),
                        depth: 1,
                        expanded: false,
                        has_children: false,
                        selected: *current_page == target,
                    });
                }
            }

            // Libraries (Win7)
            if edition.has_libraries() {
                let lib_exp = expanded.contains("nav:libraries");
                nodes.push(NavTreeNode {
                    id: "nav:libraries".to_string(),
                    label: "Libraries".to_string(),
                    icon: IconKind::Library,
                    target: ExplorerPageKind::Libraries,
                    depth: 0,
                    expanded: lib_exp,
                    has_children: true,
                    selected: *current_page == ExplorerPageKind::Libraries,
                });
                if lib_exp {
                    for kind in LibraryKind::all() {
                        let target = ExplorerPageKind::Library(*kind);
                        nodes.push(NavTreeNode {
                            id: format!("nav:lib:{:?}", kind),
                            label: kind.label().to_string(),
                            icon: kind.icon(),
                            target: target.clone(),
                            depth: 1,
                            expanded: false,
                            has_children: false,
                            selected: *current_page == target,
                        });
                    }
                }
            }

            // Homegroup (Win7)
            if edition == WindowsEdition::Win7 {
                nodes.push(NavTreeNode {
                    id: "nav:homegroup".to_string(),
                    label: "Homegroup".to_string(),
                    icon: IconKind::Network,
                    target: ExplorerPageKind::Network,
                    depth: 0,
                    expanded: false,
                    has_children: false,
                    selected: false,
                });
            }

            // Computer
            let comp_exp = expanded.contains("nav:computer");
            nodes.push(NavTreeNode {
                id: "nav:computer".to_string(),
                label: edition.computer_label().to_string(),
                icon: IconKind::Computer,
                target: ExplorerPageKind::Computer,
                depth: 0,
                expanded: comp_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::Computer,
            });
            if comp_exp {
                push_drive_nodes(&mut nodes, model, current_page, 1);
            }

            // Network
            nodes.push(NavTreeNode {
                id: "nav:network".to_string(),
                label: edition.network_label().to_string(),
                icon: IconKind::Network,
                target: ExplorerPageKind::Network,
                depth: 0,
                expanded: false,
                has_children: false,
                selected: *current_page == ExplorerPageKind::Network,
            });
        }
        WindowsEdition::Win81 => {
            let fav_exp = expanded.contains("nav:favorites");
            nodes.push(NavTreeNode {
                id: "nav:favorites".to_string(),
                label: "Favorites".to_string(),
                icon: IconKind::FolderFavorites,
                target: ExplorerPageKind::UserProfile(UserFolderKind::Favorites),
                depth: 0,
                expanded: fav_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::UserProfile(UserFolderKind::Favorites),
            });
            if fav_exp {
                for folder in [UserFolderKind::Desktop, UserFolderKind::Downloads] {
                    let target = ExplorerPageKind::UserProfile(folder);
                    nodes.push(NavTreeNode {
                        id: format!("nav:fav:{:?}", folder),
                        label: folder.label(edition).to_string(),
                        icon: folder.icon(),
                        target: target.clone(),
                        depth: 1,
                        expanded: false,
                        has_children: false,
                        selected: *current_page == target,
                    });
                }
            }
            let comp_exp = expanded.contains("nav:computer");
            nodes.push(NavTreeNode {
                id: "nav:computer".to_string(),
                label: edition.computer_label().to_string(),
                icon: IconKind::Computer,
                target: ExplorerPageKind::Computer,
                depth: 0,
                expanded: comp_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::Computer,
            });
            if comp_exp {
                for folder in UserFolderKind::this_pc_folders() {
                    let target = ExplorerPageKind::UserProfile(*folder);
                    nodes.push(NavTreeNode {
                        id: format!("nav:thispc:{:?}", folder),
                        label: folder.label(edition).to_string(),
                        icon: folder.icon(),
                        target: target.clone(),
                        depth: 1,
                        expanded: false,
                        has_children: false,
                        selected: *current_page == target,
                    });
                }
                push_drive_nodes(&mut nodes, model, current_page, 1);
            }
            nodes.push(NavTreeNode {
                id: "nav:network".to_string(),
                label: edition.network_label().to_string(),
                icon: IconKind::Network,
                target: ExplorerPageKind::Network,
                depth: 0,
                expanded: false,
                has_children: false,
                selected: *current_page == ExplorerPageKind::Network,
            });
        }
        WindowsEdition::Win10 => {
            // Quick access
            let qa_exp = expanded.contains("nav:quick_access");
            nodes.push(NavTreeNode {
                id: "nav:quick_access".to_string(),
                label: "Quick access".to_string(),
                icon: IconKind::QuickAccess,
                target: ExplorerPageKind::QuickAccess,
                depth: 0,
                expanded: qa_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::QuickAccess,
            });
            if qa_exp {
                for (idx, target) in model.pinned_folders.iter().enumerate() {
                    nodes.push(NavTreeNode {
                        id: format!("nav:qa:{}", idx),
                        label: page_title(edition, target, model),
                        icon: match target {
                            ExplorerPageKind::UserProfile(k) => k.icon(),
                            _ => IconKind::Folder,
                        },
                        target: target.clone(),
                        depth: 1,
                        expanded: false,
                        has_children: false,
                        selected: current_page == target,
                    });
                }
            }
            // OneDrive
            nodes.push(NavTreeNode {
                id: "nav:onedrive".to_string(),
                label: "OneDrive".to_string(),
                icon: IconKind::Folder,
                target: ExplorerPageKind::UserProfile(UserFolderKind::Documents),
                depth: 0,
                expanded: false,
                has_children: false,
                selected: false,
            });
            // This PC
            let comp_exp = expanded.contains("nav:computer");
            nodes.push(NavTreeNode {
                id: "nav:computer".to_string(),
                label: "This PC".to_string(),
                icon: IconKind::Computer,
                target: ExplorerPageKind::Computer,
                depth: 0,
                expanded: comp_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::Computer,
            });
            if comp_exp {
                for folder in UserFolderKind::this_pc_folders() {
                    let target = ExplorerPageKind::UserProfile(*folder);
                    nodes.push(NavTreeNode {
                        id: format!("nav:thispc:{:?}", folder),
                        label: folder.label(edition).to_string(),
                        icon: folder.icon(),
                        target: target.clone(),
                        depth: 1,
                        expanded: false,
                        has_children: false,
                        selected: *current_page == target,
                    });
                }
                push_drive_nodes(&mut nodes, model, current_page, 1);
            }
            // Network
            nodes.push(NavTreeNode {
                id: "nav:network".to_string(),
                label: "Network".to_string(),
                icon: IconKind::Network,
                target: ExplorerPageKind::Network,
                depth: 0,
                expanded: false,
                has_children: false,
                selected: *current_page == ExplorerPageKind::Network,
            });
        }
        WindowsEdition::Win11 => {
            // Home
            nodes.push(NavTreeNode {
                id: "nav:home".to_string(),
                label: "Home".to_string(),
                icon: IconKind::Home,
                target: ExplorerPageKind::QuickAccess,
                depth: 0,
                expanded: false,
                has_children: false,
                selected: *current_page == ExplorerPageKind::QuickAccess,
            });
            // Gallery
            nodes.push(NavTreeNode {
                id: "nav:gallery".to_string(),
                label: "Gallery".to_string(),
                icon: IconKind::Gallery,
                target: ExplorerPageKind::Gallery,
                depth: 0,
                expanded: false,
                has_children: false,
                selected: *current_page == ExplorerPageKind::Gallery,
            });
            // OneDrive
            nodes.push(NavTreeNode {
                id: "nav:onedrive".to_string(),
                label: "OneDrive - Personal".to_string(),
                icon: IconKind::Folder,
                target: ExplorerPageKind::UserProfile(UserFolderKind::Documents),
                depth: 0,
                expanded: false,
                has_children: false,
                selected: false,
            });
            // This PC
            let comp_exp = expanded.contains("nav:computer");
            nodes.push(NavTreeNode {
                id: "nav:computer".to_string(),
                label: "This PC".to_string(),
                icon: IconKind::Computer,
                target: ExplorerPageKind::Computer,
                depth: 0,
                expanded: comp_exp,
                has_children: true,
                selected: *current_page == ExplorerPageKind::Computer,
            });
            if comp_exp {
                push_drive_nodes(&mut nodes, model, current_page, 1);
            }
            // Network
            nodes.push(NavTreeNode {
                id: "nav:network".to_string(),
                label: "Network".to_string(),
                icon: IconKind::Network,
                target: ExplorerPageKind::Network,
                depth: 0,
                expanded: false,
                has_children: false,
                selected: *current_page == ExplorerPageKind::Network,
            });
        }
    }
    nodes
}

fn push_drive_nodes(
    nodes: &mut Vec<NavTreeNode>,
    model: &ShellModel,
    current_page: &ExplorerPageKind,
    depth: u8,
) {
    for drive in &model.drives {
        let target = ExplorerPageKind::Filesystem(drive.root_path());
        nodes.push(NavTreeNode {
            id: format!("nav:drive:{}", drive.letter.to_ascii_uppercase()),
            label: drive.display_name.clone(),
            icon: drive.kind.icon(drive.is_system_drive),
            target: target.clone(),
            depth,
            expanded: false,
            has_children: true,
            selected: *current_page == target,
        });
    }
}
