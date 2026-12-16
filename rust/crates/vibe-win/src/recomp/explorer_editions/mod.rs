//! Unified per-edition `explorer.exe` / `WINFILE.EXE` C11 -> 1:1 Rust port
//! across all 10 Windows editions:
//! Windows 11, 10, 8.1, 7, Vista, XP, 2000, 98/ME, 95, and 3.1.

#![forbid(unsafe_code)]

pub mod win10;
pub mod win11;
pub mod win2k;
pub mod win31;
pub mod win7;
pub mod win81;
pub mod win95;
pub mod win98;
pub mod winvista;
pub mod winxp;

#[cfg(test)]
mod parity_suite;

/// Supported Windows editions for authentic `explorer.exe` / `WINFILE.EXE` dispatch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerEdition {
    Win11,
    Win10,
    Win81,
    Win7,
    WinVista,
    WinXp,
    Win2k,
    Win98,
    Win95,
    Win31,
}

impl ExplorerEdition {
    /// All 10 supported editions from newest to oldest.
    pub const ALL: [Self; 10] = [
        Self::Win11,
        Self::Win10,
        Self::Win81,
        Self::Win7,
        Self::WinVista,
        Self::WinXp,
        Self::Win2k,
        Self::Win98,
        Self::Win95,
        Self::Win31,
    ];

    /// Whether this edition natively features multi-tab File Explorer (Win11 only).
    pub const fn has_tabs(self) -> bool {
        matches!(self, Self::Win11)
    }

    /// Whether this edition natively features the Explorer Ribbon (`Win8.1` and `Win10`).
    pub const fn has_ribbon(self) -> bool {
        matches!(self, Self::Win81 | Self::Win10)
    }

    /// Whether this edition natively features `Libraries` (`Win7` only in default nav).
    pub const fn has_libraries(self) -> bool {
        matches!(self, Self::Win7)
    }

    /// Whether this edition natively features the classic HTML/Active Desktop WebView
    /// left panel (`Win98` and `Win2k`).
    pub const fn has_webview(self) -> bool {
        matches!(self, Self::Win98 | Self::Win2k)
    }

    /// Whether this edition is Windows 3.1 `WINFILE.EXE` with drive bar + DOS 8.3 names.
    pub const fn has_drive_bar_dos83(self) -> bool {
        matches!(self, Self::Win31)
    }
}

/// Unified column sort selector across all 10 editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerSortColumn {
    Name,
    DateModified,
    Type,
    Size,
}

/// Unified high-level view mode across all 10 editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExplorerViewKind {
    Details,
    Icons,
    List,
    Tiles,
}

/// Unified dispatcher wrapping all 10 authentic per-edition Explorer state machines.
#[derive(Debug, Clone)]
pub enum ExplorerEditionEngine {
    Win11(win11::ExplorerWin11App),
    Win10(win10::Win10ExplorerState),
    Win81(win81::Win81Explorer),
    Win7(win7::ExplorerWin7),
    WinVista(winvista::ExplorerVistaState),
    WinXp(winxp::WinXpExplorer),
    Win2k(win2k::Win2kExplorer),
    Win98(win98::ExplorerWin98Shell),
    Win95(win95::ExplorerWin95State),
    Win31(win31::ExplorerWin31),
}

impl ExplorerEditionEngine {
    /// Creates an authentic per-edition Explorer instance.
    pub fn new(edition: ExplorerEdition) -> Self {
        match edition {
            ExplorerEdition::Win11 => Self::Win11(win11::ExplorerWin11App::new()),
            ExplorerEdition::Win10 => Self::Win10(win10::Win10ExplorerState::new("This PC")),
            ExplorerEdition::Win81 => Self::Win81(win81::Win81Explorer::new()),
            ExplorerEdition::Win7 => Self::Win7(win7::ExplorerWin7::new()),
            ExplorerEdition::WinVista => Self::WinVista(winvista::ExplorerVistaState::new()),
            ExplorerEdition::WinXp => Self::WinXp(winxp::WinXpExplorer::new()),
            ExplorerEdition::Win2k => Self::Win2k(win2k::Win2kExplorer::new()),
            ExplorerEdition::Win98 => Self::Win98(win98::ExplorerWin98Shell::new()),
            ExplorerEdition::Win95 => Self::Win95(win95::ExplorerWin95State::new()),
            ExplorerEdition::Win31 => Self::Win31(win31::ExplorerWin31::new()),
        }
    }

    pub const fn edition(&self) -> ExplorerEdition {
        match self {
            Self::Win11(_) => ExplorerEdition::Win11,
            Self::Win10(_) => ExplorerEdition::Win10,
            Self::Win81(_) => ExplorerEdition::Win81,
            Self::Win7(_) => ExplorerEdition::Win7,
            Self::WinVista(_) => ExplorerEdition::WinVista,
            Self::WinXp(_) => ExplorerEdition::WinXp,
            Self::Win2k(_) => ExplorerEdition::Win2k,
            Self::Win98(_) => ExplorerEdition::Win98,
            Self::Win95(_) => ExplorerEdition::Win95,
            Self::Win31(_) => ExplorerEdition::Win31,
        }
    }

    pub const fn has_tabs(&self) -> bool {
        self.edition().has_tabs()
    }

    pub const fn has_ribbon(&self) -> bool {
        self.edition().has_ribbon()
    }

    pub const fn has_libraries(&self) -> bool {
        self.edition().has_libraries()
    }

    pub const fn has_webview(&self) -> bool {
        self.edition().has_webview()
    }

    pub const fn has_drive_bar_dos83(&self) -> bool {
        self.edition().has_drive_bar_dos83()
    }

    /// Verifies that the active edition exposes zero fake `D:` drives in its root/computer view.
    pub fn zero_fake_d_drive(&self) -> bool {
        fn has_fake_d(s: &str) -> bool {
            let u = s.to_ascii_uppercase();
            u.contains("(D:)") || u.contains("[D:]") || u.contains("D:\\") || u == "D:"
        }
        match self {
            Self::Win11(e) => !e
                .visible_items()
                .iter()
                .any(|i| has_fake_d(&i.name) || has_fake_d(&i.path)),
            Self::Win10(e) => !e
                .visible_items()
                .iter()
                .any(|i| has_fake_d(&i.name) || has_fake_d(&i.path)),
            Self::Win81(e) => !e
                .visible_entries()
                .iter()
                .any(|i| has_fake_d(&i.name) || has_fake_d(&i.path)),
            Self::Win7(e) => !e
                .items()
                .iter()
                .any(|i| has_fake_d(&i.name) || has_fake_d(&i.full_path)),
            Self::WinVista(e) => !e
                .drives()
                .iter()
                .any(|d| d.letter == 'D' || has_fake_d(&d.display_name())),
            Self::WinXp(e) => !e
                .entries
                .iter()
                .any(|i| has_fake_d(&i.name) || has_fake_d(&i.path)),
            Self::Win2k(e) => !e
                .entries
                .iter()
                .any(|i| has_fake_d(&i.name) || has_fake_d(&i.full_path)),
            Self::Win98(e) => !e.entries().iter().any(|i| has_fake_d(&i.name)),
            Self::Win95(e) => !e.items().iter().any(|i| has_fake_d(&i.name)),
            Self::Win31(e) => !e.drives().iter().any(|d| d.letter == 'D'),
        }
    }

    /// Returns the currently displayed folder or directory path.
    pub fn current_path(&self) -> &str {
        match self {
            Self::Win11(e) => e
                .tabs
                .get(e.active_tab)
                .map(|t| t.current_path.as_str())
                .unwrap_or(""),
            Self::Win10(e) => &e.current_path,
            Self::Win81(e) => e.current_path(),
            Self::Win7(e) => e.current_path(),
            Self::WinVista(e) => e.current_path(),
            Self::WinXp(e) => &e.current_path,
            Self::Win2k(e) => &e.current_path,
            Self::Win98(e) => e.current_path(),
            Self::Win95(e) => &e.current_path,
            Self::Win31(e) => e.current_dir(),
        }
    }

    /// Navigates to `path` using the edition's native navigation method.
    pub fn navigate(&mut self, path: &str) -> bool {
        match self {
            Self::Win11(e) => e.navigate(path),
            Self::Win10(e) => e.navigate_to(path),
            Self::Win81(e) => e.navigate(path),
            Self::Win7(e) => {
                e.navigate_to(path);
                true
            }
            Self::WinVista(e) => {
                e.navigate_to(path);
                true
            }
            Self::WinXp(e) => {
                e.navigate_to(path);
                true
            }
            Self::Win2k(e) => e.navigate_to(path),
            Self::Win98(e) => {
                e.navigate(path);
                true
            }
            Self::Win95(e) => e.navigate_to(path),
            Self::Win31(e) => e.navigate_to_dir(path),
        }
    }

    pub fn go_back(&mut self) -> bool {
        match self {
            Self::Win11(e) => e.go_back(),
            Self::Win10(e) => e.go_back(),
            Self::Win81(e) => e.go_back(),
            Self::Win7(e) => e.go_back(),
            Self::WinVista(e) => e.go_back(),
            Self::WinXp(e) => e.go_back(),
            Self::Win2k(e) => e.go_back(),
            Self::Win98(e) => e.go_back(),
            // Win95 and Win3.1 have no Back history stack (authentic era behavior).
            Self::Win95(_) | Self::Win31(_) => false,
        }
    }

    pub fn go_forward(&mut self) -> bool {
        match self {
            Self::Win11(e) => e.go_forward(),
            Self::Win10(e) => e.go_forward(),
            Self::Win81(e) => e.go_forward(),
            Self::Win7(e) => e.go_forward(),
            Self::WinVista(e) => e.go_forward(),
            Self::WinXp(e) => e.go_forward(),
            Self::Win2k(e) => e.go_forward(),
            Self::Win98(e) => e.go_forward(),
            Self::Win95(_) | Self::Win31(_) => false,
        }
    }

    pub fn go_up(&mut self) -> bool {
        match self {
            Self::Win11(e) => e.go_up(),
            Self::Win10(e) => e.go_up(),
            Self::Win81(e) => e.go_up(),
            Self::Win7(e) => e.go_up(),
            // Vista replaced the Up button with clickable breadcrumb segments.
            Self::WinVista(e) => {
                let crumbs = e.breadcrumbs();
                if crumbs.len() >= 2 {
                    e.click_breadcrumb(crumbs.len() - 2)
                } else {
                    false
                }
            }
            Self::WinXp(e) => e.go_up(),
            Self::Win2k(e) => e.go_up(),
            Self::Win98(e) => e.go_up(),
            Self::Win95(e) => e.navigate_up(),
            Self::Win31(e) => {
                let cur = e.current_dir().to_string();
                if let Some(pos) = cur.rfind('\\') {
                    let parent = if pos <= 2 {
                        format!("{}\\", &cur[..pos])
                    } else {
                        cur[..pos].to_string()
                    };
                    if !parent.eq_ignore_ascii_case(&cur) {
                        return e.navigate_to_dir(&parent);
                    }
                }
                false
            }
        }
    }

    /// Applies column sorting on the active edition.
    pub fn sort_by(&mut self, col: ExplorerSortColumn) {
        match self {
            Self::Win11(e) => e.sort_by(match col {
                ExplorerSortColumn::Name => win11::ExplorerWin11SortColumn::Name,
                ExplorerSortColumn::DateModified => win11::ExplorerWin11SortColumn::DateModified,
                ExplorerSortColumn::Type => win11::ExplorerWin11SortColumn::Type,
                ExplorerSortColumn::Size => win11::ExplorerWin11SortColumn::Size,
            }),
            Self::Win10(e) => e.click_column_header(match col {
                ExplorerSortColumn::Name => win10::Win10SortColumn::Name,
                ExplorerSortColumn::DateModified => win10::Win10SortColumn::DateModified,
                ExplorerSortColumn::Type => win10::Win10SortColumn::Type,
                ExplorerSortColumn::Size => win10::Win10SortColumn::Size,
            }),
            Self::Win81(e) => e.click_column_header(match col {
                ExplorerSortColumn::Name => win81::Win81SortColumn::Name,
                ExplorerSortColumn::DateModified => win81::Win81SortColumn::DateModified,
                ExplorerSortColumn::Type => win81::Win81SortColumn::ItemType,
                ExplorerSortColumn::Size => win81::Win81SortColumn::Size,
            }),
            Self::Win7(e) => e.sort_by_column(match col {
                ExplorerSortColumn::Name => win7::Win7SortColumn::Name,
                ExplorerSortColumn::DateModified => win7::Win7SortColumn::DateModified,
                ExplorerSortColumn::Type => win7::Win7SortColumn::Type,
                ExplorerSortColumn::Size => win7::Win7SortColumn::Size,
            }),
            Self::WinVista(e) => e.click_column_header(match col {
                ExplorerSortColumn::Name => winvista::ExplorerVistaSortColumn::Name,
                ExplorerSortColumn::DateModified => winvista::ExplorerVistaSortColumn::DateModified,
                ExplorerSortColumn::Type => winvista::ExplorerVistaSortColumn::ItemType,
                ExplorerSortColumn::Size => winvista::ExplorerVistaSortColumn::Size,
            }),
            Self::WinXp(e) => e.sort_by_column(match col {
                ExplorerSortColumn::Name => winxp::WinXpExplorerSortColumn::Name,
                ExplorerSortColumn::Size => winxp::WinXpExplorerSortColumn::Size,
                ExplorerSortColumn::Type => winxp::WinXpExplorerSortColumn::Type,
                ExplorerSortColumn::DateModified => winxp::WinXpExplorerSortColumn::DateModified,
            }),
            Self::Win2k(e) => e.sort_by(match col {
                ExplorerSortColumn::Name => win2k::Win2kSortColumn::Name,
                ExplorerSortColumn::Size => win2k::Win2kSortColumn::Size,
                ExplorerSortColumn::Type => win2k::Win2kSortColumn::Type,
                ExplorerSortColumn::DateModified => win2k::Win2kSortColumn::Modified,
            }),
            Self::Win98(e) => e.sort_by(match col {
                ExplorerSortColumn::Name => win98::ExplorerWin98SortColumn::Name,
                ExplorerSortColumn::Size => win98::ExplorerWin98SortColumn::Size,
                ExplorerSortColumn::Type => win98::ExplorerWin98SortColumn::Type,
                ExplorerSortColumn::DateModified => win98::ExplorerWin98SortColumn::Modified,
            }),
            Self::Win95(e) => e.sort_by(match col {
                ExplorerSortColumn::Name => win95::Win95ColumnId::Name,
                ExplorerSortColumn::Size => win95::Win95ColumnId::Size,
                ExplorerSortColumn::Type => win95::Win95ColumnId::Type,
                ExplorerSortColumn::DateModified => win95::Win95ColumnId::Modified,
            }),
            Self::Win31(e) => e.set_sort_key(match col {
                ExplorerSortColumn::Name => win31::Win31FileSortKey::Name,
                ExplorerSortColumn::Type => win31::Win31FileSortKey::Type,
                ExplorerSortColumn::Size => win31::Win31FileSortKey::Size,
                ExplorerSortColumn::DateModified => win31::Win31FileSortKey::Date,
            }),
        }
    }

    /// Resizes a Details column width (or Win3.1 splitter) on the active edition.
    pub fn resize_column(&mut self, col: ExplorerSortColumn, width_px: i32) -> bool {
        match self {
            Self::Win11(e) => e.resize_column(
                match col {
                    ExplorerSortColumn::Name => win11::ExplorerWin11SortColumn::Name,
                    ExplorerSortColumn::DateModified => win11::ExplorerWin11SortColumn::DateModified,
                    ExplorerSortColumn::Type => win11::ExplorerWin11SortColumn::Type,
                    ExplorerSortColumn::Size => win11::ExplorerWin11SortColumn::Size,
                },
                width_px,
            ),
            Self::Win10(e) => {
                let idx = match col {
                    ExplorerSortColumn::Name => 0,
                    ExplorerSortColumn::DateModified => 1,
                    ExplorerSortColumn::Type => 2,
                    ExplorerSortColumn::Size => 2,
                };
                let delta = width_px - e.col_widths[idx];
                e.drag_column_divider(idx, delta)
            }
            Self::Win81(e) => e
                .resize_column(
                    match col {
                        ExplorerSortColumn::Name => win81::Win81SortColumn::Name,
                        ExplorerSortColumn::DateModified => win81::Win81SortColumn::DateModified,
                        ExplorerSortColumn::Type => win81::Win81SortColumn::ItemType,
                        ExplorerSortColumn::Size => win81::Win81SortColumn::Size,
                    },
                    width_px,
                )
                .is_some(),
            Self::Win7(e) => {
                e.resize_column(
                    match col {
                        ExplorerSortColumn::Name => win7::Win7SortColumn::Name,
                        ExplorerSortColumn::DateModified => win7::Win7SortColumn::DateModified,
                        ExplorerSortColumn::Type => win7::Win7SortColumn::Type,
                        ExplorerSortColumn::Size => win7::Win7SortColumn::Size,
                    },
                    width_px,
                );
                true
            }
            Self::WinVista(e) => {
                e.resize_column(
                    match col {
                        ExplorerSortColumn::Name => winvista::ExplorerVistaSortColumn::Name,
                        ExplorerSortColumn::DateModified => {
                            winvista::ExplorerVistaSortColumn::DateModified
                        }
                        ExplorerSortColumn::Type => winvista::ExplorerVistaSortColumn::ItemType,
                        ExplorerSortColumn::Size => winvista::ExplorerVistaSortColumn::Size,
                    },
                    width_px,
                ) > 0
            }
            Self::WinXp(e) => {
                let idx = match col {
                    ExplorerSortColumn::Name => 0,
                    ExplorerSortColumn::Size => 1,
                    ExplorerSortColumn::Type => 2,
                    ExplorerSortColumn::DateModified => 3,
                };
                e.resize_column(idx, width_px) > 0
            }
            Self::Win2k(e) => {
                let idx = match col {
                    ExplorerSortColumn::Name => 0,
                    ExplorerSortColumn::Size => 1,
                    ExplorerSortColumn::Type => 2,
                    ExplorerSortColumn::DateModified => 3,
                };
                e.resize_column(idx, width_px)
            }
            Self::Win98(e) => {
                e.resize_column(
                    match col {
                        ExplorerSortColumn::Name => win98::ExplorerWin98SortColumn::Name,
                        ExplorerSortColumn::Size => win98::ExplorerWin98SortColumn::Size,
                        ExplorerSortColumn::Type => win98::ExplorerWin98SortColumn::Type,
                        ExplorerSortColumn::DateModified => win98::ExplorerWin98SortColumn::Modified,
                    },
                    width_px,
                ) > 0
            }
            Self::Win95(e) => {
                e.resize_column(
                    match col {
                        ExplorerSortColumn::Name => win95::Win95ColumnId::Name,
                        ExplorerSortColumn::Size => win95::Win95ColumnId::Size,
                        ExplorerSortColumn::Type => win95::Win95ColumnId::Type,
                        ExplorerSortColumn::DateModified => win95::Win95ColumnId::Modified,
                    },
                    width_px,
                ) > 0
            }
            Self::Win31(_) => false,
        }
    }

    /// Switches view mode on the active edition.
    pub fn set_view_kind(&mut self, kind: ExplorerViewKind) {
        match self {
            Self::Win11(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => win11::ExplorerWin11ViewMode::Details,
                ExplorerViewKind::Icons => win11::ExplorerWin11ViewMode::LargeIcons,
                ExplorerViewKind::List => win11::ExplorerWin11ViewMode::List,
                ExplorerViewKind::Tiles => win11::ExplorerWin11ViewMode::Tiles,
            }),
            Self::Win10(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details | ExplorerViewKind::List => {
                    win10::Win10ExplorerViewMode::Details
                }
                ExplorerViewKind::Icons | ExplorerViewKind::Tiles => {
                    win10::Win10ExplorerViewMode::LargeIcons
                }
            }),
            Self::Win81(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => win81::Win81ViewMode::Details,
                ExplorerViewKind::Icons => win81::Win81ViewMode::LargeIcons,
                ExplorerViewKind::List => win81::Win81ViewMode::List,
                ExplorerViewKind::Tiles => win81::Win81ViewMode::Tiles,
            }),
            Self::Win7(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => win7::Win7ViewMode::Details,
                ExplorerViewKind::Icons => win7::Win7ViewMode::LargeIcons,
                ExplorerViewKind::List => win7::Win7ViewMode::List,
                ExplorerViewKind::Tiles => win7::Win7ViewMode::Tiles,
            }),
            Self::WinVista(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => winvista::ExplorerVistaViewMode::Details,
                ExplorerViewKind::Icons => winvista::ExplorerVistaViewMode::LargeIcons,
                ExplorerViewKind::List => winvista::ExplorerVistaViewMode::List,
                ExplorerViewKind::Tiles => winvista::ExplorerVistaViewMode::Tiles,
            }),
            Self::WinXp(e) => {
                e.view_mode = match kind {
                    ExplorerViewKind::Details => winxp::WinXpExplorerViewMode::Details,
                    ExplorerViewKind::Icons => winxp::WinXpExplorerViewMode::Icons,
                    ExplorerViewKind::List => winxp::WinXpExplorerViewMode::List,
                    ExplorerViewKind::Tiles => winxp::WinXpExplorerViewMode::Tiles,
                };
            }
            Self::Win2k(e) => {
                e.view_mode = match kind {
                    ExplorerViewKind::Details => win2k::Win2kViewMode::Details,
                    ExplorerViewKind::Icons | ExplorerViewKind::Tiles => {
                        win2k::Win2kViewMode::LargeIcons
                    }
                    ExplorerViewKind::List => win2k::Win2kViewMode::List,
                };
            }
            Self::Win98(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => win98::ExplorerWin98ViewMode::Details,
                ExplorerViewKind::Icons | ExplorerViewKind::Tiles => {
                    win98::ExplorerWin98ViewMode::LargeIcons
                }
                ExplorerViewKind::List => win98::ExplorerWin98ViewMode::List,
            }),
            Self::Win95(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => win95::Win95ViewMode::Details,
                ExplorerViewKind::Icons | ExplorerViewKind::Tiles => {
                    win95::Win95ViewMode::LargeIcons
                }
                ExplorerViewKind::List => win95::Win95ViewMode::List,
            }),
            Self::Win31(e) => e.set_view_mode(match kind {
                ExplorerViewKind::Details => win31::Win31ViewMode::AllFileDetails,
                ExplorerViewKind::Icons | ExplorerViewKind::List | ExplorerViewKind::Tiles => {
                    win31::Win31ViewMode::NameOnly
                }
            }),
        }
    }

    /// Sets the instant search query on editions with an Explorer search box
    /// (`Vista`, `Win7`, `Win8.1`, `Win10`, `Win11`). Returns `false` on older editions.
    pub fn set_search_query(&mut self, query: &str) -> bool {
        match self {
            Self::Win11(e) => {
                e.set_search_query(query);
                true
            }
            Self::Win10(e) => {
                e.set_search_query(query);
                true
            }
            Self::Win81(e) => {
                e.set_search_query(query);
                true
            }
            Self::Win7(e) => {
                e.set_search_query(query);
                true
            }
            Self::WinVista(e) => {
                e.set_search_query(query);
                true
            }
            Self::WinXp(_)
            | Self::Win2k(_)
            | Self::Win98(_)
            | Self::Win95(_)
            | Self::Win31(_) => false,
        }
    }

    /// Returns a human-readable status bar summary for the active edition.
    pub fn status_summary(&self) -> String {
        match self {
            Self::Win11(e) => format!("{} items", e.visible_items().len()),
            Self::Win10(e) => format!("{} items", e.visible_items().len()),
            Self::Win81(e) => e.status_text(),
            Self::Win7(e) => format!("{} items", e.items().len()),
            Self::WinVista(e) => format!("{} items", e.filtered_items().len()),
            Self::WinXp(e) => e.status_bar_text(),
            Self::Win2k(e) => format!("{} object(s)", e.entries.len()),
            Self::Win98(e) => format!("{} object(s)", e.status_bar().total_objects),
            Self::Win95(e) => e.status_bar().left_text,
            Self::Win31(e) => e.status_bar().right_text,
        }
    }
}

#[cfg(test)]
mod unified_tests {
    use super::*;

    #[test]
    fn unified_engine_instantiates_all_10_editions_with_exact_capabilities_and_zero_fake_d() {
        for edition in ExplorerEdition::ALL {
            let mut engine = ExplorerEditionEngine::new(edition);
            assert_eq!(engine.edition(), edition);
            assert!(
                engine.zero_fake_d_drive(),
                "{edition:?} must never expose a fake D: drive"
            );
            assert!(!engine.current_path().is_empty());
            assert!(!engine.status_summary().is_empty());

            // Capability matrix matches authentic Windows history.
            assert_eq!(engine.has_tabs(), edition == ExplorerEdition::Win11);
            assert_eq!(
                engine.has_ribbon(),
                matches!(edition, ExplorerEdition::Win81 | ExplorerEdition::Win10)
            );
            assert_eq!(engine.has_libraries(), edition == ExplorerEdition::Win7);
            assert_eq!(
                engine.has_webview(),
                matches!(edition, ExplorerEdition::Win98 | ExplorerEdition::Win2k)
            );
            assert_eq!(engine.has_drive_bar_dos83(), edition == ExplorerEdition::Win31);

            // Sort, view switch, and resize never panic across any edition.
            engine.sort_by(ExplorerSortColumn::Size);
            engine.set_view_kind(ExplorerViewKind::Details);
            let _ = engine.resize_column(ExplorerSortColumn::Name, 220);
        }
    }
}
