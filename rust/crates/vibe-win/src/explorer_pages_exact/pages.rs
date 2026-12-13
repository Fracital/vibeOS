//! Authentic shell page builders for My Computer / Computer / This PC,
//! Quick access / Home, Gallery, Libraries, Recycle Bin, Control Panel,
//! Network, User Profile folders, Filesystem directories, and Search Results.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use super::control_panel::{
    applets_in_category, categories_for_edition, classic_applets_for_edition, find_category,
    ControlPanelViewMode,
};
use super::types::{
    basename_win_path, normalize_win_path, ColumnSpec, DriveInfo, DriveKind, ExplorerGroup,
    ExplorerItem, ExplorerPageKind, GroupBy, IconKind, LibraryKind, RecycleItemInfo, SortColumn,
    SortOrder, UserFolderKind, WindowsEdition,
};
use super::vfs_shell::{ShellModel, VfsEntry};

/// Complete view-model rendered by an Explorer content pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageRenderData {
    pub page: ExplorerPageKind,
    pub title: String,
    pub columns: Vec<ColumnSpec>,
    pub groups: Vec<ExplorerGroup>,
    pub flat_items: Vec<ExplorerItem>,
    pub empty_message: Option<String>,
}

/// Human-readable title for any shell page on the given Windows edition.
pub fn page_title(edition: WindowsEdition, page: &ExplorerPageKind, model: &ShellModel) -> String {
    match page {
        ExplorerPageKind::Desktop => "Desktop".to_string(),
        ExplorerPageKind::Computer => edition.computer_label().to_string(),
        ExplorerPageKind::QuickAccess => edition.quick_access_label().to_string(),
        ExplorerPageKind::Gallery => "Gallery".to_string(),
        ExplorerPageKind::Libraries => "Libraries".to_string(),
        ExplorerPageKind::Library(kind) => kind.label().to_string(),
        ExplorerPageKind::RecycleBin => "Recycle Bin".to_string(),
        ExplorerPageKind::ControlPanel => "Control Panel".to_string(),
        ExplorerPageKind::ControlPanelCategory(cat_id) => find_category(edition, *cat_id)
            .map(|c| c.title.to_string())
            .unwrap_or_else(|| "Control Panel".to_string()),
        ExplorerPageKind::Network => edition.network_label().to_string(),
        ExplorerPageKind::UserProfile(kind) => kind.label(edition).to_string(),
        ExplorerPageKind::Filesystem(path) => {
            let norm = normalize_win_path(path);
            if norm.len() == 3 && norm.ends_with(":\\") {
                let letter = norm.chars().next().unwrap_or('C');
                if let Some(drive) = model.drive_by_letter(letter) {
                    return drive.display_name.clone();
                }
            }
            basename_win_path(&norm)
        }
        ExplorerPageKind::SearchResults { query, .. } => {
            format!("Search Results for \"{}\"", query)
        }
    }
}

/// Exact Details-view column definitions for a given shell page.
pub fn columns_for_page(page: &ExplorerPageKind) -> Vec<ColumnSpec> {
    match page {
        ExplorerPageKind::Computer => vec![
            ColumnSpec::new(SortColumn::Name, "Name", 220, false),
            ColumnSpec::new(SortColumn::Type, "Type", 140, false),
            ColumnSpec::new(SortColumn::TotalSize, "Total Size", 100, true),
            ColumnSpec::new(SortColumn::FreeSpace, "Free Space", 100, true),
            ColumnSpec::new(SortColumn::Comments, "Comments", 180, false),
        ],
        ExplorerPageKind::RecycleBin => vec![
            ColumnSpec::new(SortColumn::Name, "Name", 180, false),
            ColumnSpec::new(SortColumn::OriginalLocation, "Original Location", 220, false),
            ColumnSpec::new(SortColumn::DateDeleted, "Date Deleted", 140, false),
            ColumnSpec::new(SortColumn::Size, "Size", 90, true),
            ColumnSpec::new(SortColumn::Type, "Item type", 140, false),
        ],
        ExplorerPageKind::ControlPanel | ExplorerPageKind::ControlPanelCategory(_) => vec![
            ColumnSpec::new(SortColumn::Name, "Name", 220, false),
            ColumnSpec::new(SortColumn::Comments, "Comments", 340, false),
        ],
        ExplorerPageKind::Network => vec![
            ColumnSpec::new(SortColumn::Name, "Name", 220, false),
            ColumnSpec::new(SortColumn::Type, "Category", 140, false),
            ColumnSpec::new(SortColumn::Comments, "Comments", 240, false),
        ],
        _ => vec![
            ColumnSpec::new(SortColumn::Name, "Name", 240, false),
            ColumnSpec::new(SortColumn::DateModified, "Date modified", 140, false),
            ColumnSpec::new(SortColumn::Type, "Type", 140, false),
            ColumnSpec::new(SortColumn::Size, "Size", 90, true),
        ],
    }
}

/// Build the full `PageRenderData` for `page`, applying sorting, grouping, and hidden-file rules.
#[allow(clippy::too_many_arguments)]
pub fn build_page_data(
    edition: WindowsEdition,
    page: &ExplorerPageKind,
    model: &ShellModel,
    cp_view: ControlPanelViewMode,
    sort_column: SortColumn,
    sort_order: SortOrder,
    group_by: GroupBy,
    show_hidden: bool,
) -> PageRenderData {
    let title = page_title(edition, page, model);
    let columns = columns_for_page(page);

    let (mut items, default_group_order): (Vec<ExplorerItem>, Vec<String>) = match page {
        ExplorerPageKind::Desktop => (build_desktop_items(edition, model, show_hidden), Vec::new()),
        ExplorerPageKind::Computer => build_computer_items(edition, model),
        ExplorerPageKind::QuickAccess => build_quick_access_items(edition, model),
        ExplorerPageKind::Gallery => build_gallery_items(edition, model),
        ExplorerPageKind::Libraries => (build_libraries_root_items(), Vec::new()),
        ExplorerPageKind::Library(kind) => {
            let path = model.library_path(*kind);
            (build_dir_items(&path, model, show_hidden), Vec::new())
        }
        ExplorerPageKind::RecycleBin => (build_recycle_bin_items(model), Vec::new()),
        ExplorerPageKind::ControlPanel => build_control_panel_items(edition, cp_view),
        ExplorerPageKind::ControlPanelCategory(cat_id) => {
            (build_control_panel_category_items(edition, *cat_id), Vec::new())
        }
        ExplorerPageKind::Network => build_network_items(model),
        ExplorerPageKind::UserProfile(kind) => {
            let path = kind.fs_path(edition);
            (build_dir_items(&path, model, show_hidden), Vec::new())
        }
        ExplorerPageKind::Filesystem(path) => (build_dir_items(path, model, show_hidden), Vec::new()),
        ExplorerPageKind::SearchResults { scope, query } => {
            (build_search_items(edition, scope, query, model, show_hidden), Vec::new())
        }
    };

    // Sort items according to sort_column + sort_order (folders first, exact Windows Explorer rule)
    // Preserve canonical ordering on Control Panel Category view and My Computer unless explicitly sorted
    let preserve_natural_order = matches!(
        page,
        ExplorerPageKind::ControlPanel if cp_view == ControlPanelViewMode::Category
    );
    if !preserve_natural_order {
        sort_items(&mut items, sort_column, sort_order);
    }

    let groups = group_items(&items, group_by, &default_group_order);
    let empty_message = if items.is_empty() {
        Some(match page {
            ExplorerPageKind::RecycleBin => "This folder is empty.".to_string(),
            ExplorerPageKind::SearchResults { .. } => "No items match your search.".to_string(),
            _ => "This folder is empty.".to_string(),
        })
    } else {
        None
    };

    PageRenderData {
        page: page.clone(),
        title,
        columns,
        groups,
        flat_items: items,
        empty_message,
    }
}

fn build_desktop_items(
    edition: WindowsEdition,
    model: &ShellModel,
    show_hidden: bool,
) -> Vec<ExplorerItem> {
    let mut items = vec![
        ExplorerItem {
            id: "special:computer".to_string(),
            name: edition.computer_label().to_string(),
            item_type: "System Folder".to_string(),
            icon: IconKind::Computer,
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(ExplorerPageKind::Computer),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: None,
            is_folder: true,
            is_hidden: false,
            is_readonly: true,
            is_pinned: false,
            comments: "Shows the disk drives and hardware connected to this computer.".to_string(),
            preview_text: None,
        },
        ExplorerItem {
            id: "special:documents".to_string(),
            name: edition.documents_label().to_string(),
            item_type: "System Folder".to_string(),
            icon: IconKind::FolderDocuments,
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(ExplorerPageKind::UserProfile(UserFolderKind::Documents)),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: Some(UserFolderKind::Documents.fs_path(edition)),
            is_folder: true,
            is_hidden: false,
            is_readonly: false,
            is_pinned: false,
            comments: "Contains letters, reports, and other documents and files.".to_string(),
            preview_text: None,
        },
        ExplorerItem {
            id: "special:network".to_string(),
            name: edition.network_label().to_string(),
            item_type: "System Folder".to_string(),
            icon: IconKind::Network,
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(ExplorerPageKind::Network),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: None,
            is_folder: true,
            is_hidden: false,
            is_readonly: true,
            is_pinned: false,
            comments: "Displays computers and devices on your network.".to_string(),
            preview_text: None,
        },
        ExplorerItem {
            id: "special:recycle_bin".to_string(),
            name: "Recycle Bin".to_string(),
            item_type: "System Folder".to_string(),
            icon: model.recycle_bin_icon(),
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(ExplorerPageKind::RecycleBin),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: None,
            is_folder: true,
            is_hidden: false,
            is_readonly: true,
            is_pinned: false,
            comments: "Contains the files and folders that you have deleted.".to_string(),
            preview_text: None,
        },
        ExplorerItem {
            id: "special:control_panel".to_string(),
            name: "Control Panel".to_string(),
            item_type: "System Folder".to_string(),
            icon: IconKind::ControlPanel,
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(ExplorerPageKind::ControlPanel),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: None,
            is_folder: true,
            is_hidden: false,
            is_readonly: true,
            is_pinned: false,
            comments: "Change settings and customize the functionality of your computer.".to_string(),
            preview_text: None,
        },
    ];
    let desktop_path = UserFolderKind::Desktop.fs_path(edition);
    items.extend(build_dir_items(&desktop_path, model, show_hidden));
    items
}

fn drive_to_item(drive: &DriveInfo, group: Option<&str>) -> ExplorerItem {
    ExplorerItem {
        id: format!("drive:{}", drive.letter.to_ascii_uppercase()),
        name: drive.display_name.clone(),
        item_type: drive.kind.type_label().to_string(),
        icon: drive.kind.icon(drive.is_system_drive),
        group: group.map(|g| g.to_string()),
        size_bytes: Some(drive.total_bytes),
        date_modified: String::new(),
        target_page: Some(ExplorerPageKind::Filesystem(drive.root_path())),
        drive_info: Some(drive.clone()),
        recycle_info: None,
        applet_id: None,
        fs_path: Some(drive.root_path()),
        is_folder: true,
        is_hidden: false,
        is_readonly: false,
        is_pinned: false,
        comments: drive.comments.clone(),
        preview_text: None,
    }
}

fn build_computer_items(
    edition: WindowsEdition,
    model: &ShellModel,
) -> (Vec<ExplorerItem>, Vec<String>) {
    let mut items = Vec::new();
    let mut group_order = Vec::new();

    match edition {
        WindowsEdition::Win95
        | WindowsEdition::Win98
        | WindowsEdition::WinMe
        | WindowsEdition::WinNt4
        | WindowsEdition::Win2000 => {
            // Classic ungrouped My Computer: drives + Control Panel folder
            for drive in &model.drives {
                items.push(drive_to_item(drive, None));
            }
            items.push(ExplorerItem {
                id: "computer:control_panel".to_string(),
                name: "Control Panel".to_string(),
                item_type: "System Folder".to_string(),
                icon: IconKind::ControlPanel,
                group: None,
                size_bytes: None,
                date_modified: String::new(),
                target_page: Some(ExplorerPageKind::ControlPanel),
                drive_info: None,
                recycle_info: None,
                applet_id: None,
                fs_path: None,
                is_folder: true,
                is_hidden: false,
                is_readonly: true,
                is_pinned: false,
                comments: "Change settings for your computer.".to_string(),
                preview_text: None,
            });
        }
        WindowsEdition::WinXp => {
            // Exact Windows XP groups:
            // 1. Files Stored on This Computer
            // 2. Hard Disk Drives
            // 3. Devices with Removable Storage
            group_order.push("Files Stored on This Computer".to_string());
            group_order.push("Hard Disk Drives".to_string());
            group_order.push("Devices with Removable Storage".to_string());

            items.push(ExplorerItem {
                id: "xp:shared_docs".to_string(),
                name: "Shared Documents".to_string(),
                item_type: "System Folder".to_string(),
                icon: IconKind::FolderDocuments,
                group: Some("Files Stored on This Computer".to_string()),
                size_bytes: None,
                date_modified: String::new(),
                target_page: Some(ExplorerPageKind::UserProfile(UserFolderKind::Documents)),
                drive_info: None,
                recycle_info: None,
                applet_id: None,
                fs_path: Some(UserFolderKind::Documents.fs_path(edition)),
                is_folder: true,
                is_hidden: false,
                is_readonly: false,
                is_pinned: false,
                comments: "Shared documents for all users on this computer.".to_string(),
                preview_text: None,
            });
            items.push(ExplorerItem {
                id: "xp:user_docs".to_string(),
                name: "User's Documents".to_string(),
                item_type: "System Folder".to_string(),
                icon: IconKind::FolderDocuments,
                group: Some("Files Stored on This Computer".to_string()),
                size_bytes: None,
                date_modified: String::new(),
                target_page: Some(ExplorerPageKind::UserProfile(UserFolderKind::Documents)),
                drive_info: None,
                recycle_info: None,
                applet_id: None,
                fs_path: Some(UserFolderKind::Documents.fs_path(edition)),
                is_folder: true,
                is_hidden: false,
                is_readonly: false,
                is_pinned: false,
                comments: "Personal documents folder.".to_string(),
                preview_text: None,
            });

            for drive in &model.drives {
                let grp = match drive.kind {
                    DriveKind::HardDisk => "Hard Disk Drives",
                    DriveKind::Floppy | DriveKind::Optical | DriveKind::Removable => {
                        "Devices with Removable Storage"
                    }
                    DriveKind::Network => "Network Drives",
                };
                items.push(drive_to_item(drive, Some(grp)));
            }
        }
        WindowsEdition::WinVista | WindowsEdition::Win7 => {
            // Exact Windows Vista / 7 groups:
            // 1. Hard Disk Drives (with capacity bars)
            // 2. Devices with Removable Storage
            group_order.push("Hard Disk Drives".to_string());
            group_order.push("Devices with Removable Storage".to_string());

            for drive in &model.drives {
                let grp = match drive.kind {
                    DriveKind::HardDisk => "Hard Disk Drives",
                    DriveKind::Floppy | DriveKind::Optical | DriveKind::Removable => {
                        "Devices with Removable Storage"
                    }
                    DriveKind::Network => "Network Location",
                };
                items.push(drive_to_item(drive, Some(grp)));
            }
        }
        WindowsEdition::Win81 | WindowsEdition::Win10 | WindowsEdition::Win11 => {
            // Exact Windows 8.1 / 10 / 11 groups:
            // 1. Folders (Desktop, Documents, Downloads, Music, Pictures, Videos)
            // 2. Devices and drives
            group_order.push("Folders".to_string());
            group_order.push("Devices and drives".to_string());

            for folder in UserFolderKind::this_pc_folders() {
                items.push(ExplorerItem {
                    id: format!("thispc:folder:{:?}", folder),
                    name: folder.label(edition).to_string(),
                    item_type: "System Folder".to_string(),
                    icon: folder.icon(),
                    group: Some("Folders".to_string()),
                    size_bytes: None,
                    date_modified: String::new(),
                    target_page: Some(ExplorerPageKind::UserProfile(*folder)),
                    drive_info: None,
                    recycle_info: None,
                    applet_id: None,
                    fs_path: Some(folder.fs_path(edition)),
                    is_folder: true,
                    is_hidden: false,
                    is_readonly: false,
                    is_pinned: false,
                    comments: String::new(),
                    preview_text: None,
                });
            }

            for drive in &model.drives {
                items.push(drive_to_item(drive, Some("Devices and drives")));
            }
        }
    }

    (items, group_order)
}

fn build_quick_access_items(
    edition: WindowsEdition,
    model: &ShellModel,
) -> (Vec<ExplorerItem>, Vec<String>) {
    let folders_group = if edition == WindowsEdition::Win11 {
        "Quick access"
    } else {
        "Frequent folders"
    };
    let recent_group = if edition == WindowsEdition::Win11 {
        "Recent"
    } else {
        "Recent files"
    };
    let group_order = vec![folders_group.to_string(), recent_group.to_string()];
    let mut items = Vec::new();

    for (idx, target) in model.pinned_folders.iter().enumerate() {
        let label = page_title(edition, target, model);
        let icon = match target {
            ExplorerPageKind::UserProfile(k) => k.icon(),
            ExplorerPageKind::Computer => IconKind::Computer,
            _ => IconKind::Folder,
        };
        let fs_path = match target {
            ExplorerPageKind::UserProfile(k) => Some(k.fs_path(edition)),
            ExplorerPageKind::Filesystem(p) => Some(p.clone()),
            _ => None,
        };
        items.push(ExplorerItem {
            id: format!("qa:pinned:{}", idx),
            name: label,
            item_type: "File folder".to_string(),
            icon,
            group: Some(folders_group.to_string()),
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(target.clone()),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path,
            is_folder: true,
            is_hidden: false,
            is_readonly: false,
            is_pinned: true,
            comments: "Pinned to Quick access".to_string(),
            preview_text: None,
        });
    }

    for (idx, rf) in model.recent_files.iter().enumerate() {
        items.push(ExplorerItem {
            id: format!("qa:recent:{}", idx),
            name: rf.name.clone(),
            item_type: rf.item_type.clone(),
            icon: rf.icon,
            group: Some(recent_group.to_string()),
            size_bytes: Some(rf.size_bytes),
            date_modified: rf.date_modified.clone(),
            target_page: None,
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: Some(rf.path.clone()),
            is_folder: false,
            is_hidden: false,
            is_readonly: false,
            is_pinned: false,
            comments: rf.folder_label.clone(),
            preview_text: model
                .get_entry(&rf.path)
                .and_then(|e| e.preview_text.clone()),
        });
    }

    (items, group_order)
}

fn build_gallery_items(
    edition: WindowsEdition,
    model: &ShellModel,
) -> (Vec<ExplorerItem>, Vec<String>) {
    let pics_path = UserFolderKind::Pictures.fs_path(edition);
    let entries = model.list_dir(&pics_path, false);
    let group_name = "Pictures".to_string();
    let items: Vec<ExplorerItem> = entries
        .into_iter()
        .filter(|e| !e.is_dir)
        .map(|e| {
            let mut item = vfs_entry_to_item(&e);
            item.group = Some(group_name.clone());
            item
        })
        .collect();
    (items, vec![group_name])
}

fn build_libraries_root_items() -> Vec<ExplorerItem> {
    LibraryKind::all()
        .iter()
        .map(|kind| ExplorerItem {
            id: format!("library:{:?}", kind),
            name: kind.label().to_string(),
            item_type: "Library".to_string(),
            icon: kind.icon(),
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: Some(ExplorerPageKind::Library(*kind)),
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: None,
            is_folder: true,
            is_hidden: false,
            is_readonly: false,
            is_pinned: false,
            comments: format!("Includes {}", kind.label()),
            preview_text: None,
        })
        .collect()
}

fn build_recycle_bin_items(model: &ShellModel) -> Vec<ExplorerItem> {
    model
        .recycle_bin
        .iter()
        .map(|r| ExplorerItem {
            id: r.id.clone(),
            name: r.name.clone(),
            item_type: r.item_type.clone(),
            icon: r.icon,
            group: None,
            size_bytes: Some(r.size_bytes),
            date_modified: r.date_deleted.clone(),
            target_page: None,
            drive_info: None,
            recycle_info: Some(RecycleItemInfo {
                original_location: r.original_location.clone(),
                date_deleted: r.date_deleted.clone(),
            }),
            applet_id: None,
            fs_path: Some(r.original_path.clone()),
            is_folder: r.is_dir,
            is_hidden: false,
            is_readonly: false,
            is_pinned: false,
            comments: r.original_location.clone(),
            preview_text: None,
        })
        .collect()
}

fn build_control_panel_items(
    edition: WindowsEdition,
    view: ControlPanelViewMode,
) -> (Vec<ExplorerItem>, Vec<String>) {
    match view {
        ControlPanelViewMode::Category => {
            let group_title = if edition.uses_xp_control_panel_categories() {
                "Pick a category"
            } else {
                "Adjust your computer's settings"
            };
            let items: Vec<ExplorerItem> = categories_for_edition(edition)
                .into_iter()
                .map(|cat| ExplorerItem {
                    id: format!("cpcat:{:?}", cat.id),
                    name: cat.title.to_string(),
                    item_type: "Control Panel Category".to_string(),
                    icon: cat.icon,
                    group: Some(group_title.to_string()),
                    size_bytes: None,
                    date_modified: String::new(),
                    target_page: Some(ExplorerPageKind::ControlPanelCategory(cat.id)),
                    drive_info: None,
                    recycle_info: None,
                    applet_id: None,
                    fs_path: None,
                    is_folder: true,
                    is_hidden: false,
                    is_readonly: true,
                    is_pinned: false,
                    comments: cat.quick_tasks.join("; "),
                    preview_text: None,
                })
                .collect();
            (items, vec![group_title.to_string()])
        }
        ControlPanelViewMode::LargeIcons | ControlPanelViewMode::SmallIcons => {
            let items: Vec<ExplorerItem> = classic_applets_for_edition(edition)
                .into_iter()
                .map(|app| ExplorerItem {
                    id: format!("cpapp:{:?}", app.id),
                    name: app.name.to_string(),
                    item_type: "Control Panel Item".to_string(),
                    icon: app.icon,
                    group: None,
                    size_bytes: None,
                    date_modified: String::new(),
                    target_page: None,
                    drive_info: None,
                    recycle_info: None,
                    applet_id: Some(app.id),
                    fs_path: None,
                    is_folder: false,
                    is_hidden: false,
                    is_readonly: true,
                    is_pinned: false,
                    comments: app.description.to_string(),
                    preview_text: Some(format!("Command: {}", app.command)),
                })
                .collect();
            (items, Vec::new())
        }
    }
}

fn build_control_panel_category_items(
    edition: WindowsEdition,
    cat_id: super::types::ControlPanelCategoryId,
) -> Vec<ExplorerItem> {
    applets_in_category(edition, cat_id)
        .into_iter()
        .map(|app| ExplorerItem {
            id: format!("cpapp:{:?}", app.id),
            name: app.name.to_string(),
            item_type: "Control Panel Item".to_string(),
            icon: app.icon,
            group: None,
            size_bytes: None,
            date_modified: String::new(),
            target_page: None,
            drive_info: None,
            recycle_info: None,
            applet_id: Some(app.id),
            fs_path: None,
            is_folder: false,
            is_hidden: false,
            is_readonly: true,
            is_pinned: false,
            comments: app.description.to_string(),
            preview_text: Some(format!("Command: {}", app.command)),
        })
        .collect()
}

fn build_network_items(model: &ShellModel) -> (Vec<ExplorerItem>, Vec<String>) {
    let mut group_order = Vec::new();
    let mut items = Vec::new();
    for node in &model.network_nodes {
        if !group_order.contains(&node.group) {
            group_order.push(node.group.clone());
        }
        items.push(ExplorerItem {
            id: node.id.clone(),
            name: node.name.clone(),
            item_type: node.item_type.clone(),
            icon: node.icon,
            group: Some(node.group.clone()),
            size_bytes: None,
            date_modified: String::new(),
            target_page: None,
            drive_info: None,
            recycle_info: None,
            applet_id: None,
            fs_path: None,
            is_folder: true,
            is_hidden: false,
            is_readonly: true,
            is_pinned: false,
            comments: node.comments.clone(),
            preview_text: None,
        });
    }
    (items, group_order)
}

fn vfs_entry_to_item(entry: &VfsEntry) -> ExplorerItem {
    ExplorerItem {
        id: format!("fs:{}", entry.path.to_ascii_lowercase()),
        name: entry.name.clone(),
        item_type: entry.item_type(),
        icon: entry.icon(),
        group: None,
        size_bytes: if entry.is_dir {
            None
        } else {
            Some(entry.size_bytes)
        },
        date_modified: entry.date_modified.clone(),
        target_page: if entry.is_dir {
            Some(ExplorerPageKind::Filesystem(entry.path.clone()))
        } else {
            None
        },
        drive_info: None,
        recycle_info: None,
        applet_id: None,
        fs_path: Some(entry.path.clone()),
        is_folder: entry.is_dir,
        is_hidden: entry.is_hidden,
        is_readonly: entry.is_readonly,
        is_pinned: false,
        comments: String::new(),
        preview_text: entry.preview_text.clone(),
    }
}

fn build_dir_items(dir_path: &str, model: &ShellModel, show_hidden: bool) -> Vec<ExplorerItem> {
    model
        .list_dir(dir_path, show_hidden)
        .iter()
        .map(vfs_entry_to_item)
        .collect()
}

fn build_search_items(
    edition: WindowsEdition,
    scope: &ExplorerPageKind,
    query: &str,
    model: &ShellModel,
    show_hidden: bool,
) -> Vec<ExplorerItem> {
    let prefix_owned = match scope {
        ExplorerPageKind::Filesystem(p) => Some(p.clone()),
        ExplorerPageKind::UserProfile(k) => Some(k.fs_path(edition)),
        ExplorerPageKind::Library(k) => Some(model.library_path(*k)),
        _ => None,
    };
    model
        .search_vfs(prefix_owned.as_deref(), query, show_hidden)
        .iter()
        .map(vfs_entry_to_item)
        .collect()
}

/// Sort items with Windows Explorer folders-first semantics.
pub fn sort_items(items: &mut [ExplorerItem], column: SortColumn, order: SortOrder) {
    items.sort_by(|a, b| {
        // Folders always sort before files in Windows Explorer
        let folder_cmp = b.is_folder.cmp(&a.is_folder);
        if folder_cmp != Ordering::Equal {
            return folder_cmp;
        }
        let primary = match column {
            SortColumn::Name => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()),
            SortColumn::DateModified => a.date_modified.cmp(&b.date_modified),
            SortColumn::Type => a
                .item_type
                .to_ascii_lowercase()
                .cmp(&b.item_type.to_ascii_lowercase()),
            SortColumn::Size => a.size_bytes.unwrap_or(0).cmp(&b.size_bytes.unwrap_or(0)),
            SortColumn::OriginalLocation => {
                let la = a
                    .recycle_info
                    .as_ref()
                    .map(|r| r.original_location.as_str())
                    .unwrap_or("");
                let lb = b
                    .recycle_info
                    .as_ref()
                    .map(|r| r.original_location.as_str())
                    .unwrap_or("");
                la.to_ascii_lowercase().cmp(&lb.to_ascii_lowercase())
            }
            SortColumn::DateDeleted => {
                let da = a
                    .recycle_info
                    .as_ref()
                    .map(|r| r.date_deleted.as_str())
                    .unwrap_or("");
                let db = b
                    .recycle_info
                    .as_ref()
                    .map(|r| r.date_deleted.as_str())
                    .unwrap_or("");
                da.cmp(db)
            }
            SortColumn::TotalSize => {
                let ta = a.drive_info.as_ref().map(|d| d.total_bytes).unwrap_or(0);
                let tb = b.drive_info.as_ref().map(|d| d.total_bytes).unwrap_or(0);
                ta.cmp(&tb)
            }
            SortColumn::FreeSpace => {
                let fa = a.drive_info.as_ref().map(|d| d.free_bytes).unwrap_or(0);
                let fb = b.drive_info.as_ref().map(|d| d.free_bytes).unwrap_or(0);
                fa.cmp(&fb)
            }
            SortColumn::Comments => a
                .comments
                .to_ascii_lowercase()
                .cmp(&b.comments.to_ascii_lowercase()),
        };

        let ordered = match order {
            SortOrder::Ascending => primary,
            SortOrder::Descending => primary.reverse(),
        };
        if ordered != Ordering::Equal {
            ordered
        } else {
            a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase())
        }
    });
}

fn group_items(
    items: &[ExplorerItem],
    group_by: GroupBy,
    default_order: &[String],
) -> Vec<ExplorerGroup> {
    match group_by {
        GroupBy::None => Vec::new(),
        GroupBy::Default => {
            if default_order.is_empty() && items.iter().all(|i| i.group.is_none()) {
                return Vec::new();
            }
            let mut buckets: BTreeMap<String, Vec<ExplorerItem>> = BTreeMap::new();
            for item in items {
                let key = item
                    .group
                    .clone()
                    .unwrap_or_else(|| "Unspecified".to_string());
                buckets.entry(key).or_default().push(item.clone());
            }
            let mut result = Vec::new();
            for title in default_order {
                if let Some(list) = buckets.remove(title) {
                    if !list.is_empty() {
                        result.push(ExplorerGroup {
                            title: title.clone(),
                            items: list,
                            collapsed: false,
                        });
                    }
                }
            }
            for (title, list) in buckets {
                if !list.is_empty() {
                    result.push(ExplorerGroup {
                        title,
                        items: list,
                        collapsed: false,
                    });
                }
            }
            result
        }
        GroupBy::Name => {
            let mut buckets: BTreeMap<String, Vec<ExplorerItem>> = BTreeMap::new();
            for item in items {
                let first = item
                    .name
                    .chars()
                    .next()
                    .map(|c| c.to_ascii_uppercase())
                    .unwrap_or('#');
                let label = match first {
                    'A'..='H' => "A - H",
                    'I'..='P' => "I - P",
                    'Q'..='Z' => "Q - Z",
                    _ => "0 - 9",
                };
                buckets
                    .entry(label.to_string())
                    .or_default()
                    .push(item.clone());
            }
            buckets
                .into_iter()
                .map(|(title, items)| ExplorerGroup {
                    title,
                    items,
                    collapsed: false,
                })
                .collect()
        }
        GroupBy::Type => {
            let mut buckets: BTreeMap<String, Vec<ExplorerItem>> = BTreeMap::new();
            for item in items {
                buckets
                    .entry(item.item_type.clone())
                    .or_default()
                    .push(item.clone());
            }
            buckets
                .into_iter()
                .map(|(title, items)| ExplorerGroup {
                    title,
                    items,
                    collapsed: false,
                })
                .collect()
        }
        GroupBy::DateModified => {
            let mut buckets: BTreeMap<String, Vec<ExplorerItem>> = BTreeMap::new();
            for item in items {
                let key = if item.date_modified.is_empty() {
                    "Unspecified".to_string()
                } else {
                    item.date_modified
                        .split_whitespace()
                        .next()
                        .unwrap_or("Unspecified")
                        .to_string()
                };
                buckets.entry(key).or_default().push(item.clone());
            }
            buckets
                .into_iter()
                .map(|(title, items)| ExplorerGroup {
                    title,
                    items,
                    collapsed: false,
                })
                .collect()
        }
        GroupBy::Size => {
            let mut buckets: BTreeMap<&'static str, Vec<ExplorerItem>> = BTreeMap::new();
            for item in items {
                let bucket = match item.size_bytes {
                    None => "Unspecified",
                    Some(0) => "Empty (0 KB)",
                    Some(1..=16_384) => "Tiny (0 - 16 KB)",
                    Some(16_385..=1_048_576) => "Small (16 KB - 1 MB)",
                    Some(1_048_577..=134_217_728) => "Medium (1 - 128 MB)",
                    Some(_) => "Large (> 128 MB)",
                };
                buckets.entry(bucket).or_default().push(item.clone());
            }
            buckets
                .into_iter()
                .map(|(title, items)| ExplorerGroup {
                    title: title.to_string(),
                    items,
                    collapsed: false,
                })
                .collect()
        }
    }
}
