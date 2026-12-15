//! Multi-column grid and category layout engine for Windows Control Panel.
//!
//! PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryChoiceElement
//! PORT-REF: control.exe:shell32/cpview.uix:CategoryList
//! PORT-REF: control.exe:shell32/ctrlfldr.cpp:CControlPanelFolder::CreateViewObject

use super::applets::{
    applets_for_edition, modern_category_icon_stem, CategoryTaskSpec, CplAppletSpec,
    ModernCategoryId, XpCategoryId, MODERN_CATEGORIES, XP_CATEGORIES,
};
use super::{ControlPanelEdition, ControlPanelState, ControlPanelViewMode, Rect};

/// Classic `SysListView32` `LVS_ICON` cell dimensions (Windows 95 through XP).
///
/// PORT-REF: control.exe:comctl32/lvicon.c:ListView_IComputeSpacing
pub const CLASSIC_CELL_W: i32 = 75;
pub const CLASSIC_CELL_H: i32 = 75;
pub const CLASSIC_CELL_GAP_X: i32 = 8;
pub const CLASSIC_CELL_GAP_Y: i32 = 8;
pub const CLASSIC_ICON_SIZE: i32 = 32;

/// Classic `SysHeader32` and `LVS_REPORT` Details view dimensions.
///
/// PORT-REF: control.exe:shell32/ctrlfldr.cpp:c_control_cols
pub const DETAILS_HEADER_HEIGHT: i32 = 22;
pub const DETAILS_ROW_HEIGHT: i32 = 20;
pub const DETAILS_NAME_COL_WIDTH: i32 = 220;

/// Windows XP Luna Common Tasks left pane width.
///
/// PORT-REF: control.exe:shell32/cpview.cpp:CCplView::EnumCategoryChoiceWebViewInfo
pub const XP_TASKS_PANE_WIDTH: i32 = 200;
pub const XP_CATEGORY_ICON_SIZE: i32 = 48;
pub const XP_CATEGORY_BANNER_HEIGHT: i32 = 35;

/// Windows 7 / 8.1 / 10 / 11 Control Panel metrics.
pub const MODERN_HEADER_HEIGHT: i32 = 54;
pub const MODERN_CATEGORY_ICON_SIZE: i32 = 48;
pub const MODERN_LARGE_COL_W: i32 = 220;
pub const MODERN_LARGE_ROW_H: i32 = 44;
pub const MODERN_SMALL_COL_W: i32 = 200;
pub const MODERN_SMALL_ROW_H: i32 = 24;

/// Hit-test target returned by `ControlPanelLayout::hit_test`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HitTarget {
    Applet {
        applet_id: &'static str,
        cpl_file: &'static str,
        title: &'static str,
    },
    Category(usize),
    CategoryTask {
        cpl_file: &'static str,
        applet_id: &'static str,
        title: &'static str,
        task_args: Option<&'static str>,
    },
    SwitchView(ControlPanelViewMode),
    ToggleViewDropdown,
    BackToHome,
    ExternalLink(&'static str),
}

/// Single icon cell in Classic `LVS_ICON` multi-column grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassicIconCell {
    pub applet_index: usize,
    pub applet_id: &'static str,
    pub cpl_file: &'static str,
    pub label: &'static str,
    pub icon_stem: &'static str,
    pub cell_rect: Rect,
    pub icon_rect: Rect,
    pub label_rect: Rect,
    pub col: usize,
    pub row: usize,
}

/// Column header in Classic Details (`SysHeader32`) view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailsHeaderColumn {
    pub title: &'static str,
    pub rect: Rect,
}

/// Single row in Classic Details (`Name | Comments`) view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailsRow {
    pub applet_index: usize,
    pub applet_id: &'static str,
    pub cpl_file: &'static str,
    pub name: &'static str,
    pub comment: &'static str,
    pub icon_stem: &'static str,
    pub row_rect: Rect,
    pub icon_rect: Rect,
    pub name_rect: Rect,
    pub comment_rect: Rect,
}

/// Link inside an XP Common Tasks card.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpTaskLink {
    pub label: &'static str,
    pub rect: Rect,
    pub target: HitTarget,
}

/// Collapsible card in the XP Luna left Common Tasks pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpTaskCard {
    pub title: &'static str,
    pub header_rect: Rect,
    pub body_rect: Rect,
    pub links: Vec<XpTaskLink>,
}

/// XP Luna left Common Tasks pane (`#6375D6` / `#7BA2E7`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpCommonTasksPane {
    pub pane_rect: Rect,
    pub cards: Vec<XpTaskCard>,
}

/// One cell in the XP 2-column 10-category grid (`gridlayout(5,2)`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpCategoryCell {
    pub category_index: usize,
    pub title: &'static str,
    pub icon_stem: &'static str,
    pub cell_rect: Rect,
    pub icon_rect: Rect,
    pub label_rect: Rect,
    pub col: usize,
    pub row: usize,
}

/// Clickable task row inside a category drill-down or modern category cell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CategoryTaskItem {
    pub title: &'static str,
    pub cpl_file: &'static str,
    pub applet_id: &'static str,
    pub task_args: Option<&'static str>,
    pub rect: Rect,
}

/// One applet cell inside a drilled-in category (2-column grid per `cpview.uix`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CategoryAppletCell {
    pub applet_id: &'static str,
    pub cpl_file: &'static str,
    pub label: &'static str,
    pub icon_stem: &'static str,
    pub cell_rect: Rect,
    pub icon_rect: Rect,
    pub label_rect: Rect,
    pub col: usize,
    pub row: usize,
}

/// XP Category drill-down layout (`cpview.uix` `CategoryView`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XpCategoryDetailLayout {
    pub category_index: usize,
    pub banner_rect: Rect,
    pub banner_icon_rect: Rect,
    pub banner_icon_stem: &'static str,
    pub banner_title: &'static str,
    pub tasks_header_rect: Rect,
    pub tasks_header_text: &'static str,
    pub tasks: Vec<CategoryTaskItem>,
    pub applets_header_rect: Rect,
    pub applets_header_text: &'static str,
    pub applets: Vec<CategoryAppletCell>,
}

/// Item in the Modern `View by:` dropdown menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViewMenuOption {
    pub label: &'static str,
    pub mode: ControlPanelViewMode,
    pub rect: Rect,
}

/// Modern Control Panel top header (`Adjust your computer's settings` + `View by:`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModernHeaderLayout {
    pub header_rect: Rect,
    pub title_rect: Rect,
    pub title_text: String,
    pub back_link_rect: Option<Rect>,
    pub view_by_label_rect: Rect,
    pub view_by_button_rect: Rect,
    pub view_by_current_label: &'static str,
    pub view_menu_rect: Option<Rect>,
    pub view_menu_options: Vec<ViewMenuOption>,
}

/// One cell in the Modern 2-column 8-category grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModernCategoryCell {
    pub category_index: usize,
    pub title: &'static str,
    pub icon_stem: &'static str,
    pub cell_rect: Rect,
    pub icon_rect: Rect,
    pub title_rect: Rect,
    pub tasks: Vec<CategoryTaskItem>,
    pub col: usize,
    pub row: usize,
}

/// Modern category drill-down layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModernCategoryDetailLayout {
    pub category_index: usize,
    pub title: &'static str,
    pub icon_stem: &'static str,
    pub icon_rect: Rect,
    pub title_rect: Rect,
    pub tasks: Vec<CategoryTaskItem>,
    pub applets: Vec<CategoryAppletCell>,
}

/// Single cell in Modern `Large icons` (32px) or `Small icons` (16px) multi-column grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModernIconCell {
    pub applet_index: usize,
    pub applet_id: &'static str,
    pub cpl_file: &'static str,
    pub label: &'static str,
    pub icon_stem: &'static str,
    pub icon_size: u16,
    pub cell_rect: Rect,
    pub icon_rect: Rect,
    pub label_rect: Rect,
    pub col: usize,
    pub row: usize,
}

/// Active body layout variant for Control Panel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlPanelBodyLayout {
    ClassicIcons {
        tasks_pane: Option<XpCommonTasksPane>,
        list_rect: Rect,
        cells: Vec<ClassicIconCell>,
    },
    ClassicDetails {
        tasks_pane: Option<XpCommonTasksPane>,
        list_rect: Rect,
        columns: Vec<DetailsHeaderColumn>,
        rows: Vec<DetailsRow>,
    },
    XpCategoryHome {
        tasks_pane: XpCommonTasksPane,
        content_rect: Rect,
        directive_rect: Rect,
        directive_text: &'static str,
        categories: Vec<XpCategoryCell>,
    },
    XpCategoryDetail {
        tasks_pane: XpCommonTasksPane,
        content_rect: Rect,
        detail: XpCategoryDetailLayout,
    },
    ModernCategoryHome {
        header: ModernHeaderLayout,
        content_rect: Rect,
        categories: Vec<ModernCategoryCell>,
    },
    ModernCategoryDetail {
        header: ModernHeaderLayout,
        content_rect: Rect,
        detail: ModernCategoryDetailLayout,
    },
    ModernIconGrid {
        header: ModernHeaderLayout,
        content_rect: Rect,
        icon_size: u16,
        cells: Vec<ModernIconCell>,
    },
}

/// Complete computed Control Panel layout for a given state and viewport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelLayout {
    pub viewport: Rect,
    pub edition: ControlPanelEdition,
    pub view_mode: ControlPanelViewMode,
    pub column_count: usize,
    pub content_height: i32,
    pub body: ControlPanelBodyLayout,
}

fn filter_applets(edition: ControlPanelEdition, query: &str) -> Vec<(usize, &'static CplAppletSpec)> {
    let q = query.trim().to_ascii_lowercase();
    let catalog = applets_for_edition(edition);
    catalog
        .iter()
        .enumerate()
        .filter(|(_, a)| {
            if q.is_empty() {
                true
            } else {
                a.name.to_ascii_lowercase().contains(&q)
                    || a.cpl_file.to_ascii_lowercase().contains(&q)
                    || a.comment.to_ascii_lowercase().contains(&q)
            }
        })
        .collect()
}

fn build_xp_tasks_pane(
    viewport: Rect,
    view_mode: ControlPanelViewMode,
    active_category: Option<usize>,
) -> XpCommonTasksPane {
    let pane_w = XP_TASKS_PANE_WIDTH.min(viewport.w / 3).max(150);
    let pane_rect = Rect::new(viewport.x, viewport.y, pane_w, viewport.h);
    let card_x = pane_rect.x + 12;
    let card_w = (pane_rect.w - 24).max(100);

    let mut cards = Vec::new();
    let mut y = pane_rect.y + 12;

    // Card 1: Control Panel
    let header_rect = Rect::new(card_x, y, card_w, 24);
    y += 24;
    let mut cp_links = Vec::new();
    let body_top = y;
    let mut ly = y + 8;

    if active_category.is_some() {
        cp_links.push(XpTaskLink {
            label: "Back to Control Panel",
            rect: Rect::new(card_x + 10, ly, card_w - 20, 18),
            target: HitTarget::BackToHome,
        });
        ly += 22;
    }

    let (switch_label, switch_mode) = match view_mode {
        ControlPanelViewMode::XpCategory => {
            ("Switch to Classic View", ControlPanelViewMode::ClassicIcons)
        }
        _ => ("Switch to Category View", ControlPanelViewMode::XpCategory),
    };
    cp_links.push(XpTaskLink {
        label: switch_label,
        rect: Rect::new(card_x + 10, ly, card_w - 20, 18),
        target: HitTarget::SwitchView(switch_mode),
    });
    ly += 24;

    let body_rect = Rect::new(card_x, body_top, card_w, ly - body_top + 4);
    cards.push(XpTaskCard {
        title: "Control Panel",
        header_rect,
        body_rect,
        links: cp_links,
    });
    y = body_rect.bottom() + 12;

    // Card 2: See Also
    let sa_header = Rect::new(card_x, y, card_w, 24);
    y += 24;
    let sa_body_top = y;
    let sa_links = vec![
        XpTaskLink {
            label: "Windows Update",
            rect: Rect::new(card_x + 10, y + 8, card_w - 20, 18),
            target: HitTarget::ExternalLink("Windows Update"),
        },
        XpTaskLink {
            label: "Help and Support",
            rect: Rect::new(card_x + 10, y + 30, card_w - 20, 18),
            target: HitTarget::ExternalLink("Help and Support"),
        },
    ];
    let sa_body = Rect::new(card_x, sa_body_top, card_w, 56);
    cards.push(XpTaskCard {
        title: "See Also",
        header_rect: sa_header,
        body_rect: sa_body,
        links: sa_links,
    });

    XpCommonTasksPane { pane_rect, cards }
}

fn build_modern_header(
    viewport: Rect,
    view_mode: ControlPanelViewMode,
    active_category: Option<usize>,
    view_menu_open: bool,
) -> ModernHeaderLayout {
    let header_rect = Rect::new(viewport.x, viewport.y, viewport.w, MODERN_HEADER_HEIGHT);
    let (title_text, back_link_rect) = if let Some(cat_idx) = active_category {
        let cat_title = MODERN_CATEGORIES
            .get(cat_idx)
            .map(|c| c.title)
            .unwrap_or("Control Panel");
        (
            format!("Control Panel > {}", cat_title),
            Some(Rect::new(viewport.x + 24, viewport.y + 8, 120, 18)),
        )
    } else {
        ("Adjust your computer's settings".to_string(), None)
    };

    let title_y = if back_link_rect.is_some() {
        viewport.y + 26
    } else {
        viewport.y + 16
    };
    let view_btn_w = 104;
    let view_btn_x = (viewport.right() - 24 - view_btn_w).max(viewport.x + 220);
    let view_label_w = 56;
    let view_label_x = (view_btn_x - view_label_w - 6).max(viewport.x + 160);

    let title_rect = Rect::new(
        viewport.x + 24,
        title_y,
        (view_label_x - (viewport.x + 24) - 12).max(120),
        24,
    );
    let view_by_label_rect = Rect::new(view_label_x, viewport.y + 18, view_label_w, 20);
    let view_by_button_rect = Rect::new(view_btn_x, viewport.y + 16, view_btn_w, 24);
    let view_by_current_label = match view_mode {
        ControlPanelViewMode::ModernLargeIcons => "Large icons",
        ControlPanelViewMode::ModernSmallIcons => "Small icons",
        _ => "Category",
    };

    let (view_menu_rect, view_menu_options) = if view_menu_open {
        let menu_x = view_by_button_rect.x;
        let menu_y = view_by_button_rect.bottom() + 2;
        let menu_w = view_by_button_rect.w.max(112);
        let opt_h = 24;
        let opts = vec![
            ViewMenuOption {
                label: "Category",
                mode: ControlPanelViewMode::ModernCategory,
                rect: Rect::new(menu_x + 1, menu_y + 2, menu_w - 2, opt_h),
            },
            ViewMenuOption {
                label: "Large icons",
                mode: ControlPanelViewMode::ModernLargeIcons,
                rect: Rect::new(menu_x + 1, menu_y + 2 + opt_h, menu_w - 2, opt_h),
            },
            ViewMenuOption {
                label: "Small icons",
                mode: ControlPanelViewMode::ModernSmallIcons,
                rect: Rect::new(menu_x + 1, menu_y + 2 + opt_h * 2, menu_w - 2, opt_h),
            },
        ];
        let menu_rect = Rect::new(menu_x, menu_y, menu_w, opt_h * 3 + 4);
        (Some(menu_rect), opts)
    } else {
        (None, Vec::new())
    };

    ModernHeaderLayout {
        header_rect,
        title_rect,
        title_text,
        back_link_rect,
        view_by_label_rect,
        view_by_button_rect,
        view_by_current_label,
        view_menu_rect,
        view_menu_options,
    }
}

/// Compute the full multi-column layout for the active edition and view mode.
///
/// PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryChoiceElement
pub fn compute_layout(state: &ControlPanelState, viewport: Rect) -> ControlPanelLayout {
    let scroll_y = state.scroll_y.max(0);
    let filtered = filter_applets(state.edition, &state.search_query);

    // Search query in Category view falls back to a multi-column icon grid of matches.
    let effective_mode = if !state.search_query.trim().is_empty() {
        match state.view_mode {
            ControlPanelViewMode::XpCategory => ControlPanelViewMode::ClassicIcons,
            ControlPanelViewMode::ModernCategory => ControlPanelViewMode::ModernLargeIcons,
            other => other,
        }
    } else {
        state.view_mode
    };

    match effective_mode {
        ControlPanelViewMode::ClassicIcons => {
            let tasks_pane = if state.edition == ControlPanelEdition::WinXp {
                Some(build_xp_tasks_pane(viewport, effective_mode, None))
            } else {
                None
            };
            let list_x = tasks_pane
                .as_ref()
                .map(|p| p.pane_rect.right())
                .unwrap_or(viewport.x);
            let list_rect = Rect::new(list_x, viewport.y, (viewport.right() - list_x).max(1), viewport.h);
            let pad = 12;
            let usable_w = (list_rect.w - pad * 2).max(CLASSIC_CELL_W);
            let stride_x = CLASSIC_CELL_W + CLASSIC_CELL_GAP_X;
            let stride_y = CLASSIC_CELL_H + CLASSIC_CELL_GAP_Y;
            let cols = ((usable_w + CLASSIC_CELL_GAP_X) / stride_x).max(1) as usize;

            let mut cells = Vec::with_capacity(filtered.len());
            let mut max_bottom = list_rect.y + pad;
            for (i, (applet_index, applet)) in filtered.iter().enumerate() {
                let col = i % cols;
                let row = i / cols;
                let cx = list_rect.x + pad + (col as i32) * stride_x;
                let cy = list_rect.y + pad + (row as i32) * stride_y - scroll_y;
                let cell_rect = Rect::new(cx, cy, CLASSIC_CELL_W, CLASSIC_CELL_H);
                let icon_rect = Rect::new(
                    cx + (CLASSIC_CELL_W - CLASSIC_ICON_SIZE) / 2,
                    cy + 4,
                    CLASSIC_ICON_SIZE,
                    CLASSIC_ICON_SIZE,
                );
                let label_rect = Rect::new(
                    cx + 2,
                    icon_rect.bottom() + 4,
                    CLASSIC_CELL_W - 4,
                    CLASSIC_CELL_H - (CLASSIC_ICON_SIZE + 10),
                );
                max_bottom = max_bottom.max(cell_rect.bottom() + scroll_y + pad);
                cells.push(ClassicIconCell {
                    applet_index: *applet_index,
                    applet_id: applet.id,
                    cpl_file: applet.cpl_file,
                    label: applet.name,
                    icon_stem: applet.icon_stem,
                    cell_rect,
                    icon_rect,
                    label_rect,
                    col,
                    row,
                });
            }

            ControlPanelLayout {
                viewport,
                edition: state.edition,
                view_mode: effective_mode,
                column_count: cols,
                content_height: (max_bottom - list_rect.y).max(list_rect.h),
                body: ControlPanelBodyLayout::ClassicIcons {
                    tasks_pane,
                    list_rect,
                    cells,
                },
            }
        }

        ControlPanelViewMode::ClassicDetails => {
            let tasks_pane = if state.edition == ControlPanelEdition::WinXp {
                Some(build_xp_tasks_pane(viewport, effective_mode, None))
            } else {
                None
            };
            let list_x = tasks_pane
                .as_ref()
                .map(|p| p.pane_rect.right())
                .unwrap_or(viewport.x);
            let list_rect = Rect::new(list_x, viewport.y, (viewport.right() - list_x).max(1), viewport.h);
            let name_w = DETAILS_NAME_COL_WIDTH.min((list_rect.w / 2).max(120));
            let comment_w = (list_rect.w - name_w).max(80);
            let columns = vec![
                DetailsHeaderColumn {
                    title: "Name",
                    rect: Rect::new(list_rect.x, list_rect.y, name_w, DETAILS_HEADER_HEIGHT),
                },
                DetailsHeaderColumn {
                    title: "Comments",
                    rect: Rect::new(
                        list_rect.x + name_w,
                        list_rect.y,
                        comment_w,
                        DETAILS_HEADER_HEIGHT,
                    ),
                },
            ];

            let mut rows = Vec::with_capacity(filtered.len());
            let mut ry = list_rect.y + DETAILS_HEADER_HEIGHT - scroll_y;
            for (applet_index, applet) in filtered.iter() {
                let row_rect = Rect::new(list_rect.x, ry, list_rect.w, DETAILS_ROW_HEIGHT);
                let icon_rect = Rect::new(list_rect.x + 4, ry + 2, 16, 16);
                let name_rect = Rect::new(list_rect.x + 24, ry + 2, name_w - 28, 16);
                let comment_rect = Rect::new(list_rect.x + name_w + 6, ry + 2, comment_w - 10, 16);
                rows.push(DetailsRow {
                    applet_index: *applet_index,
                    applet_id: applet.id,
                    cpl_file: applet.cpl_file,
                    name: applet.name,
                    comment: applet.comment,
                    icon_stem: applet.icon_stem,
                    row_rect,
                    icon_rect,
                    name_rect,
                    comment_rect,
                });
                ry += DETAILS_ROW_HEIGHT;
            }
            let total_h = DETAILS_HEADER_HEIGHT + (rows.len() as i32) * DETAILS_ROW_HEIGHT + 8;

            ControlPanelLayout {
                viewport,
                edition: state.edition,
                view_mode: effective_mode,
                column_count: 2,
                content_height: total_h.max(list_rect.h),
                body: ControlPanelBodyLayout::ClassicDetails {
                    tasks_pane,
                    list_rect,
                    columns,
                    rows,
                },
            }
        }

        ControlPanelViewMode::XpCategory => {
            let tasks_pane = build_xp_tasks_pane(viewport, effective_mode, state.active_category);
            let content_rect = Rect::new(
                tasks_pane.pane_rect.right(),
                viewport.y,
                (viewport.right() - tasks_pane.pane_rect.right()).max(1),
                viewport.h,
            );

            if let Some(cat_idx) = state.active_category.and_then(XpCategoryId::from_index) {
                let spec = &XP_CATEGORIES[cat_idx.index()];
                let banner_rect = Rect::new(
                    content_rect.x,
                    content_rect.y,
                    content_rect.w,
                    XP_CATEGORY_BANNER_HEIGHT,
                );
                let banner_icon_rect = Rect::new(content_rect.x + 16, content_rect.y + 4, 28, 28);
                let mut y = banner_rect.bottom() + 18 - scroll_y;
                let tasks_header_rect = Rect::new(content_rect.x + 24, y, content_rect.w - 48, 20);
                y += 26;

                let mut tasks = Vec::with_capacity(spec.tasks.len());
                for task in spec.tasks {
                    tasks.push(CategoryTaskItem {
                        title: task.title,
                        cpl_file: task.cpl_file,
                        applet_id: task.applet_id,
                        task_args: task.task_args,
                        rect: Rect::new(content_rect.x + 36, y, content_rect.w - 60, 20),
                    });
                    y += 24;
                }

                y += 14;
                let applets_header_rect = Rect::new(content_rect.x + 24, y, content_rect.w - 48, 20);
                y += 28;

                // 2-column applet grid per `cpview.uix` `gridlayout(-1,2)`
                let cols: usize = 2;
                let pad_x = 24;
                let gap_x = 16;
                let gap_y = 12;
                let col_w = ((content_rect.w - pad_x * 2 - gap_x) / 2).max(160);
                let row_h = 44;

                let cat_applets: Vec<&'static CplAppletSpec> = applets_for_edition(state.edition)
                    .iter()
                    .filter(|a| a.xp_category == cat_idx)
                    .collect();

                let mut applets = Vec::with_capacity(cat_applets.len());
                let mut max_bottom = y;
                for (i, a) in cat_applets.iter().enumerate() {
                    let col = i % cols;
                    let row = i / cols;
                    let ax = content_rect.x + pad_x + (col as i32) * (col_w + gap_x);
                    let ay = y + (row as i32) * (row_h + gap_y);
                    let cell_rect = Rect::new(ax, ay, col_w, row_h);
                    let icon_rect = Rect::new(ax + 4, ay + 6, 32, 32);
                    let label_rect = Rect::new(ax + 44, ay + 12, (col_w - 48).max(40), 22);
                    max_bottom = max_bottom.max(cell_rect.bottom() + scroll_y + 16);
                    applets.push(CategoryAppletCell {
                        applet_id: a.id,
                        cpl_file: a.cpl_file,
                        label: a.name,
                        icon_stem: a.icon_stem,
                        cell_rect,
                        icon_rect,
                        label_rect,
                        col,
                        row,
                    });
                }

                ControlPanelLayout {
                    viewport,
                    edition: state.edition,
                    view_mode: effective_mode,
                    column_count: cols,
                    content_height: (max_bottom - content_rect.y).max(content_rect.h),
                    body: ControlPanelBodyLayout::XpCategoryDetail {
                        tasks_pane,
                        content_rect,
                        detail: XpCategoryDetailLayout {
                            category_index: cat_idx.index(),
                            banner_rect,
                            banner_icon_rect,
                            banner_icon_stem: spec.icon_stem,
                            banner_title: spec.title,
                            tasks_header_rect,
                            tasks_header_text: "Pick a task...",
                            tasks,
                            applets_header_rect,
                            applets_header_text: "or pick a Control Panel icon",
                            applets,
                        },
                    },
                }
            } else {
                // XP Home: "Pick a category" + 2-column 10-category grid (`gridlayout(5,2)`)
                let directive_rect = Rect::new(
                    content_rect.x + 16,
                    content_rect.y + 18 - scroll_y,
                    content_rect.w - 32,
                    28,
                );
                let cols: usize = 2;
                let pad_x = 16;
                let gap_x = 12;
                let gap_y = 12;
                let col_w = ((content_rect.w - pad_x * 2 - gap_x) / 2).max(180);
                let row_h = 64;
                let grid_top = directive_rect.bottom() + 16;

                let mut categories = Vec::with_capacity(XP_CATEGORIES.len());
                let mut max_bottom = grid_top;
                for (i, cat) in XP_CATEGORIES.iter().enumerate() {
                    let col = i % cols;
                    let row = i / cols;
                    let cx = content_rect.x + pad_x + (col as i32) * (col_w + gap_x);
                    let cy = grid_top + (row as i32) * (row_h + gap_y);
                    let cell_rect = Rect::new(cx, cy, col_w, row_h);
                    let icon_rect = Rect::new(
                        cx + 2,
                        cy + (row_h - XP_CATEGORY_ICON_SIZE) / 2,
                        XP_CATEGORY_ICON_SIZE,
                        XP_CATEGORY_ICON_SIZE,
                    );
                    let label_rect = Rect::new(
                        icon_rect.right() + 8,
                        cy + 5,
                        (col_w - XP_CATEGORY_ICON_SIZE - 12).max(60),
                        row_h - 10,
                    );
                    max_bottom = max_bottom.max(cell_rect.bottom() + scroll_y + 20);
                    categories.push(XpCategoryCell {
                        category_index: i,
                        title: cat.title,
                        icon_stem: cat.icon_stem,
                        cell_rect,
                        icon_rect,
                        label_rect,
                        col,
                        row,
                    });
                }

                ControlPanelLayout {
                    viewport,
                    edition: state.edition,
                    view_mode: effective_mode,
                    column_count: cols,
                    content_height: (max_bottom - content_rect.y).max(content_rect.h),
                    body: ControlPanelBodyLayout::XpCategoryHome {
                        tasks_pane,
                        content_rect,
                        directive_rect,
                        directive_text: "Pick a category",
                        categories,
                    },
                }
            }
        }

        ControlPanelViewMode::ModernCategory => {
            let header = build_modern_header(
                viewport,
                effective_mode,
                state.active_category,
                state.view_menu_open,
            );
            let content_rect = Rect::new(
                viewport.x,
                header.header_rect.bottom(),
                viewport.w,
                (viewport.h - header.header_rect.h).max(1),
            );

            if let Some(cat_idx) = state.active_category.and_then(ModernCategoryId::from_index) {
                let spec = &MODERN_CATEGORIES[cat_idx.index()];
                let icon_stem = modern_category_icon_stem(state.edition, cat_idx);
                let icon_rect = Rect::new(content_rect.x + 28, content_rect.y + 12 - scroll_y, 48, 48);
                let title_rect = Rect::new(
                    icon_rect.right() + 14,
                    content_rect.y + 22 - scroll_y,
                    (content_rect.w - 100).max(120),
                    24,
                );

                let mut y = icon_rect.bottom() + 14;
                let mut tasks = Vec::with_capacity(spec.tasks.len());
                for task in spec.tasks {
                    tasks.push(CategoryTaskItem {
                        title: task.title,
                        cpl_file: task.cpl_file,
                        applet_id: task.applet_id,
                        task_args: task.task_args,
                        rect: Rect::new(content_rect.x + 40, y, (content_rect.w - 80).max(120), 20),
                    });
                    y += 24;
                }

                y += 16;
                let cols: usize = 2;
                let pad_x = 28;
                let gap_x = 20;
                let gap_y = 12;
                let col_w = ((content_rect.w - pad_x * 2 - gap_x) / 2).max(180);
                let row_h = 44;

                let cat_applets: Vec<&'static CplAppletSpec> = applets_for_edition(state.edition)
                    .iter()
                    .filter(|a| a.modern_category == cat_idx)
                    .collect();

                let mut applets = Vec::with_capacity(cat_applets.len());
                let mut max_bottom = y;
                for (i, a) in cat_applets.iter().enumerate() {
                    let col = i % cols;
                    let row = i / cols;
                    let ax = content_rect.x + pad_x + (col as i32) * (col_w + gap_x);
                    let ay = y + (row as i32) * (row_h + gap_y);
                    let cell_rect = Rect::new(ax, ay, col_w, row_h);
                    let a_icon_rect = Rect::new(ax + 4, ay + 6, 32, 32);
                    let a_label_rect = Rect::new(ax + 44, ay + 12, (col_w - 48).max(60), 22);
                    max_bottom = max_bottom.max(cell_rect.bottom() + scroll_y + 16);
                    applets.push(CategoryAppletCell {
                        applet_id: a.id,
                        cpl_file: a.cpl_file,
                        label: a.name,
                        icon_stem: a.icon_stem,
                        cell_rect,
                        icon_rect: a_icon_rect,
                        label_rect: a_label_rect,
                        col,
                        row,
                    });
                }

                ControlPanelLayout {
                    viewport,
                    edition: state.edition,
                    view_mode: effective_mode,
                    column_count: cols,
                    content_height: (max_bottom - content_rect.y).max(content_rect.h),
                    body: ControlPanelBodyLayout::ModernCategoryDetail {
                        header,
                        content_rect,
                        detail: ModernCategoryDetailLayout {
                            category_index: cat_idx.index(),
                            title: spec.title,
                            icon_stem,
                            icon_rect,
                            title_rect,
                            tasks,
                            applets,
                        },
                    },
                }
            } else {
                // Modern Home: 2-column 8-category grid (4 rows x 2 columns)
                let cols: usize = 2;
                let pad_x = 16;
                let gap_x = 14;
                let gap_y = 16;
                let col_w = ((content_rect.w - pad_x * 2 - gap_x) / 2).max(200);
                let base_row_h = 104;
                let grid_top = content_rect.y + 12 - scroll_y;
                let text_w = (col_w - MODERN_CATEGORY_ICON_SIZE - 14).max(80);
                let title_style = crate::ported::text_render::TextStyle::regular(14.0);
                let task_style = crate::ported::text_render::TextStyle::regular(11.0);

                // Compute per-row heights so wrapped titles or sublinks never clip or overlap.
                let num_rows = (MODERN_CATEGORIES.len() + cols - 1) / cols;
                let mut row_heights = vec![base_row_h; num_rows];
                for (i, cat) in MODERN_CATEGORIES.iter().enumerate() {
                    let row = i / cols;
                    let title_lines = estimate_wrapped_lines(cat.title, text_w, title_style);
                    let title_h = if title_lines <= 1 { 22 } else { title_lines * 17 + 4 };
                    let mut needed_h = 4 + title_h + 4;
                    for task in cat.tasks {
                        let task_lines = estimate_wrapped_lines(task.title, text_w, task_style);
                        let task_h = if task_lines <= 1 { 18 } else { task_lines * 14 + 4 };
                        needed_h += task_h + 2;
                    }
                    row_heights[row] = row_heights[row].max(needed_h + 4);
                }

                let mut row_tops = Vec::with_capacity(num_rows);
                let mut ry = grid_top;
                for &rh in &row_heights {
                    row_tops.push(ry);
                    ry += rh + gap_y;
                }

                let mut categories = Vec::with_capacity(MODERN_CATEGORIES.len());
                let mut max_bottom = grid_top;
                for (i, cat) in MODERN_CATEGORIES.iter().enumerate() {
                    let col = i % cols;
                    let row = i / cols;
                    let cx = content_rect.x + pad_x + (col as i32) * (col_w + gap_x);
                    let cy = row_tops[row];
                    let row_h = row_heights[row];
                    let cell_rect = Rect::new(cx, cy, col_w, row_h);
                    let icon_rect = Rect::new(
                        cx + 2,
                        cy + 4,
                        MODERN_CATEGORY_ICON_SIZE,
                        MODERN_CATEGORY_ICON_SIZE,
                    );
                    let text_x = icon_rect.right() + 10;
                    let title_lines = estimate_wrapped_lines(cat.title, text_w, title_style);
                    let title_h = if title_lines <= 1 { 22 } else { title_lines * 17 + 4 };
                    let title_rect = Rect::new(text_x, cy + 4, text_w, title_h);

                    let mut tasks = Vec::with_capacity(cat.tasks.len());
                    let mut ty = title_rect.bottom() + 4;
                    for task in cat.tasks {
                        let task_lines = estimate_wrapped_lines(task.title, text_w, task_style);
                        let task_h = if task_lines <= 1 { 18 } else { task_lines * 14 + 4 };
                        tasks.push(CategoryTaskItem {
                            title: task.title,
                            cpl_file: task.cpl_file,
                            applet_id: task.applet_id,
                            task_args: task.task_args,
                            rect: Rect::new(text_x, ty, text_w, task_h),
                        });
                        ty += task_h + 2;
                    }

                    max_bottom = max_bottom.max(cell_rect.bottom() + scroll_y + 16);
                    categories.push(ModernCategoryCell {
                        category_index: i,
                        title: cat.title,
                        icon_stem: modern_category_icon_stem(state.edition, cat.id),
                        cell_rect,
                        icon_rect,
                        title_rect,
                        tasks,
                        col,
                        row,
                    });
                }

                ControlPanelLayout {
                    viewport,
                    edition: state.edition,
                    view_mode: effective_mode,
                    column_count: cols,
                    content_height: (max_bottom - content_rect.y).max(content_rect.h),
                    body: ControlPanelBodyLayout::ModernCategoryHome {
                        header,
                        content_rect,
                        categories,
                    },
                }
            }
        }

        ControlPanelViewMode::ModernLargeIcons | ControlPanelViewMode::ModernSmallIcons => {
            let header = build_modern_header(viewport, effective_mode, None, state.view_menu_open);
            let content_rect = Rect::new(
                viewport.x,
                header.header_rect.bottom(),
                viewport.w,
                (viewport.h - header.header_rect.h).max(1),
            );
            let is_large = effective_mode == ControlPanelViewMode::ModernLargeIcons;
            let icon_size: u16 = if is_large { 32 } else { 16 };
            let col_w = if is_large {
                MODERN_LARGE_COL_W
            } else {
                MODERN_SMALL_COL_W
            };
            let row_h = if is_large {
                MODERN_LARGE_ROW_H
            } else {
                MODERN_SMALL_ROW_H
            };
            let pad_x = 24;
            let gap_x = 12;
            let gap_y = if is_large { 10 } else { 6 };
            let usable_w = (content_rect.w - pad_x * 2).max(col_w);
            let cols = ((usable_w + gap_x) / (col_w + gap_x)).max(1) as usize;

            let mut cells = Vec::with_capacity(filtered.len());
            let mut max_bottom = content_rect.y + 12;
            for (i, (applet_index, applet)) in filtered.iter().enumerate() {
                let col = i % cols;
                let row = i / cols;
                let cx = content_rect.x + pad_x + (col as i32) * (col_w + gap_x);
                let cy = content_rect.y + 12 + (row as i32) * (row_h + gap_y) - scroll_y;
                let cell_rect = Rect::new(cx, cy, col_w, row_h);
                let sz = icon_size as i32;
                let icon_rect = Rect::new(cx + 4, cy + (row_h - sz) / 2, sz, sz);
                let label_rect = Rect::new(
                    icon_rect.right() + 8,
                    cy + (row_h - 18) / 2,
                    (col_w - sz - 16).max(40),
                    18,
                );
                max_bottom = max_bottom.max(cell_rect.bottom() + scroll_y + 16);
                cells.push(ModernIconCell {
                    applet_index: *applet_index,
                    applet_id: applet.id,
                    cpl_file: applet.cpl_file,
                    label: applet.name,
                    icon_stem: applet.icon_stem,
                    icon_size,
                    cell_rect,
                    icon_rect,
                    label_rect,
                    col,
                    row,
                });
            }

            ControlPanelLayout {
                viewport,
                edition: state.edition,
                view_mode: effective_mode,
                column_count: cols,
                content_height: (max_bottom - content_rect.y).max(content_rect.h),
                body: ControlPanelBodyLayout::ModernIconGrid {
                    header,
                    content_rect,
                    icon_size,
                    cells,
                },
            }
        }
    }
}

fn hit_test_tasks_pane(pane: &XpCommonTasksPane, x: i32, y: i32) -> Option<HitTarget> {
    if !pane.pane_rect.contains_point(x, y) {
        return None;
    }
    for card in &pane.cards {
        for link in &card.links {
            if link.rect.contains_point(x, y) {
                return Some(link.target.clone());
            }
        }
    }
    None
}

fn hit_test_modern_header(header: &ModernHeaderLayout, x: i32, y: i32) -> Option<HitTarget> {
    if let Some(menu_rect) = header.view_menu_rect {
        if menu_rect.contains_point(x, y) {
            for opt in &header.view_menu_options {
                if opt.rect.contains_point(x, y) {
                    return Some(HitTarget::SwitchView(opt.mode));
                }
            }
        }
    }
    if header.view_by_button_rect.contains_point(x, y) {
        return Some(HitTarget::ToggleViewDropdown);
    }
    if let Some(back_rect) = header.back_link_rect {
        if back_rect.contains_point(x, y) {
            return Some(HitTarget::BackToHome);
        }
    }
    None
}

impl ControlPanelLayout {
    /// Hit-test a client coordinate `(x, y)` against all interactive elements.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<HitTarget> {
        match &self.body {
            ControlPanelBodyLayout::ClassicIcons {
                tasks_pane, cells, ..
            } => {
                if let Some(pane) = tasks_pane {
                    if let Some(hit) = hit_test_tasks_pane(pane, x, y) {
                        return Some(hit);
                    }
                }
                for cell in cells {
                    if cell.cell_rect.contains_point(x, y) {
                        return Some(HitTarget::Applet {
                            applet_id: cell.applet_id,
                            cpl_file: cell.cpl_file,
                            title: cell.label,
                        });
                    }
                }
                None
            }

            ControlPanelBodyLayout::ClassicDetails {
                tasks_pane, rows, ..
            } => {
                if let Some(pane) = tasks_pane {
                    if let Some(hit) = hit_test_tasks_pane(pane, x, y) {
                        return Some(hit);
                    }
                }
                for row in rows {
                    if row.row_rect.contains_point(x, y) {
                        return Some(HitTarget::Applet {
                            applet_id: row.applet_id,
                            cpl_file: row.cpl_file,
                            title: row.name,
                        });
                    }
                }
                None
            }

            ControlPanelBodyLayout::XpCategoryHome {
                tasks_pane,
                categories,
                ..
            } => {
                if let Some(hit) = hit_test_tasks_pane(tasks_pane, x, y) {
                    return Some(hit);
                }
                for cat in categories {
                    if cat.cell_rect.contains_point(x, y) {
                        return Some(HitTarget::Category(cat.category_index));
                    }
                }
                None
            }

            ControlPanelBodyLayout::XpCategoryDetail {
                tasks_pane, detail, ..
            } => {
                if let Some(hit) = hit_test_tasks_pane(tasks_pane, x, y) {
                    return Some(hit);
                }
                for task in &detail.tasks {
                    if task.rect.contains_point(x, y) {
                        return Some(HitTarget::CategoryTask {
                            cpl_file: task.cpl_file,
                            applet_id: task.applet_id,
                            title: task.title,
                            task_args: task.task_args,
                        });
                    }
                }
                for app in &detail.applets {
                    if app.cell_rect.contains_point(x, y) {
                        return Some(HitTarget::Applet {
                            applet_id: app.applet_id,
                            cpl_file: app.cpl_file,
                            title: app.label,
                        });
                    }
                }
                None
            }

            ControlPanelBodyLayout::ModernCategoryHome {
                header, categories, ..
            } => {
                if let Some(hit) = hit_test_modern_header(header, x, y) {
                    return Some(hit);
                }
                for cat in categories {
                    for task in &cat.tasks {
                        if task.rect.contains_point(x, y) {
                            return Some(HitTarget::CategoryTask {
                                cpl_file: task.cpl_file,
                                applet_id: task.applet_id,
                                title: task.title,
                                task_args: task.task_args,
                            });
                        }
                    }
                    if cat.title_rect.contains_point(x, y) || cat.icon_rect.contains_point(x, y) {
                        return Some(HitTarget::Category(cat.category_index));
                    }
                }
                None
            }

            ControlPanelBodyLayout::ModernCategoryDetail { header, detail, .. } => {
                if let Some(hit) = hit_test_modern_header(header, x, y) {
                    return Some(hit);
                }
                for task in &detail.tasks {
                    if task.rect.contains_point(x, y) {
                        return Some(HitTarget::CategoryTask {
                            cpl_file: task.cpl_file,
                            applet_id: task.applet_id,
                            title: task.title,
                            task_args: task.task_args,
                        });
                    }
                }
                for app in &detail.applets {
                    if app.cell_rect.contains_point(x, y) {
                        return Some(HitTarget::Applet {
                            applet_id: app.applet_id,
                            cpl_file: app.cpl_file,
                            title: app.label,
                        });
                    }
                }
                None
            }

            ControlPanelBodyLayout::ModernIconGrid { header, cells, .. } => {
                if let Some(hit) = hit_test_modern_header(header, x, y) {
                    return Some(hit);
                }
                for cell in cells {
                    if cell.cell_rect.contains_point(x, y) {
                        return Some(HitTarget::Applet {
                            applet_id: cell.applet_id,
                            cpl_file: cell.cpl_file,
                            title: cell.label,
                        });
                    }
                }
                None
            }
        }
    }

    /// Return all cell bounding rectangles in the primary grid/table for overlap verification.
    pub fn primary_cell_rects(&self) -> Vec<Rect> {
        match &self.body {
            ControlPanelBodyLayout::ClassicIcons { cells, .. } => {
                cells.iter().map(|c| c.cell_rect).collect()
            }
            ControlPanelBodyLayout::ClassicDetails { rows, .. } => {
                rows.iter().map(|r| r.row_rect).collect()
            }
            ControlPanelBodyLayout::XpCategoryHome { categories, .. } => {
                categories.iter().map(|c| c.cell_rect).collect()
            }
            ControlPanelBodyLayout::XpCategoryDetail { detail, .. } => {
                detail.applets.iter().map(|a| a.cell_rect).collect()
            }
            ControlPanelBodyLayout::ModernCategoryHome { categories, .. } => {
                categories.iter().map(|c| c.cell_rect).collect()
            }
            ControlPanelBodyLayout::ModernCategoryDetail { detail, .. } => {
                detail.applets.iter().map(|a| a.cell_rect).collect()
            }
            ControlPanelBodyLayout::ModernIconGrid { cells, .. } => {
                cells.iter().map(|c| c.cell_rect).collect()
            }
        }
    }
}

/// Estimate how many lines `text` wraps into within `max_width` using word breaks.
fn estimate_wrapped_lines(
    text: &str,
    max_width: i32,
    style: crate::ported::text_render::TextStyle,
) -> i32 {
    if max_width <= 0 || crate::ported::text_render::measure_text_px(text, style) <= max_width {
        return 1;
    }
    let mut lines = 0i32;
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else {
            let candidate = format!("{current} {word}");
            if crate::ported::text_render::measure_text_px(&candidate, style) <= max_width {
                current = candidate;
            } else {
                lines += 1;
                current = word.to_string();
            }
        }
    }
    if !current.is_empty() {
        lines += 1;
    }
    lines.max(1)
}

/// Helper to keep unused import check clean when `CategoryTaskSpec` is re-exported.
#[allow(dead_code)]
const fn _task_spec_size() -> usize {
    core::mem::size_of::<CategoryTaskSpec>()
}
