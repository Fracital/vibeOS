#![forbid(unsafe_code)]

//! 1:1 port of Windows Control Panel from Microsoft NT 5.1 (`shell/cpls/` and
//! `shell/shell32/control*.c`, `cpview.cpp`, `cpnamespc.cpp`, `ctrlfldr.cpp`)
//! plus authentic Windows 95 through Windows 11 multi-column grid and category views.
//!
//! PORT-REF: control.exe:shell32/control1.c:CPL_LoadModule
//! PORT-REF: control.exe:shell32/ctrlfldr.cpp:CControlPanelFolder::CreateViewObject
//! PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryChoiceElement
//! PORT-REF: control.exe:shell32/cpnamespc.cpp:CCplNamespace

pub mod applets;
pub mod layout;
pub mod render;

pub use applets::{
    applets_for_edition, icon_asset_path, modern_category_icon_stem, CategoryTaskSpec,
    CplAppletSpec, ModernCategoryId, ModernCategorySpec, XpCategoryId, XpCategorySpec,
    MODERN_CATEGORIES, WIN10_APPLETS, WIN11_APPLETS, WIN2000_APPLETS, WIN7_APPLETS,
    WIN81_APPLETS, WIN95_APPLETS, WIN98_APPLETS, WINME_APPLETS, WINNT4_APPLETS, WINXP_APPLETS,
    XP_CATEGORIES,
};
pub use layout::{
    compute_layout, CategoryAppletCell, CategoryTaskItem, ClassicIconCell, ControlPanelBodyLayout,
    ControlPanelLayout, DetailsHeaderColumn, DetailsRow, HitTarget, ModernCategoryCell,
    ModernCategoryDetailLayout, ModernHeaderLayout, ModernIconCell, ViewMenuOption,
    XpCategoryCell, XpCategoryDetailLayout, XpCommonTasksPane, XpTaskCard, XpTaskLink,
    CLASSIC_CELL_GAP_X, CLASSIC_CELL_GAP_Y, CLASSIC_CELL_H, CLASSIC_CELL_W, CLASSIC_ICON_SIZE,
    DETAILS_HEADER_HEIGHT, DETAILS_NAME_COL_WIDTH, DETAILS_ROW_HEIGHT, MODERN_CATEGORY_ICON_SIZE,
    MODERN_HEADER_HEIGHT, MODERN_LARGE_COL_W, MODERN_LARGE_ROW_H, MODERN_SMALL_COL_W,
    MODERN_SMALL_ROW_H, XP_CATEGORY_BANNER_HEIGHT, XP_CATEGORY_ICON_SIZE, XP_TASKS_PANE_WIDTH,
};
pub use render::{
    emit_draw_calls, render_control_panel_rgba32, DrawCall, TextAlign, COLOR_BLACK,
    COLOR_CLASSIC_HEADER_FACE, COLOR_CLASSIC_SELECTION, COLOR_MODERN_CATEGORY_GREEN,
    COLOR_MODERN_HEADER_WIN10, COLOR_MODERN_HEADER_WIN7, COLOR_MODERN_TASK_BLUE, COLOR_WHITE,
    COLOR_XP_CARD_BODY, COLOR_XP_HEADING, COLOR_XP_LINK, COLOR_XP_PANE_BOTTOM, COLOR_XP_PANE_TOP,
};

/// Axis-aligned integer rectangle in client coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub const ZERO: Self = Self::new(0, 0, 0, 0);

    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn right(self) -> i32 {
        self.x + self.w
    }

    pub const fn bottom(self) -> i32 {
        self.y + self.h
    }

    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub const fn contains_point(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub const fn intersects(self, other: Rect) -> bool {
        !self.is_empty()
            && !other.is_empty()
            && self.x < other.right()
            && self.right() > other.x
            && self.y < other.bottom()
            && self.bottom() > other.y
    }
}

/// Straight-alpha 8-bit sRGB RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba {
    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn from_hex(hex: u32) -> Self {
        Self {
            r: ((hex >> 16) & 0xFF) as u8,
            g: ((hex >> 8) & 0xFF) as u8,
            b: (hex & 0xFF) as u8,
            a: 255,
        }
    }

    pub const fn lerp(self, other: Rgba, t: u8) -> Rgba {
        let inv = 255 - t as u32;
        let tf = t as u32;
        Rgba {
            r: ((self.r as u32 * inv + other.r as u32 * tf) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tf) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tf) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tf) / 255) as u8,
        }
    }
}

/// Supported Windows Control Panel editions from Windows 95 to Windows 11.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelEdition {
    Win95,
    Win98,
    WinMe,
    WinNt4,
    Win2000,
    WinXp,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl ControlPanelEdition {
    pub const ALL: [ControlPanelEdition; 10] = [
        Self::Win95,
        Self::Win98,
        Self::WinMe,
        Self::WinNt4,
        Self::Win2000,
        Self::WinXp,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Subdirectory name under `public/icons/windows-real/cpl/`.
    pub const fn icon_folder(self) -> &'static str {
        match self {
            Self::Win95 => "win95",
            Self::Win98 => "win98",
            Self::WinMe => "winme",
            Self::WinNt4 => "winnt4",
            Self::Win2000 => "win2k",
            Self::WinXp => "winxp",
            Self::Win7 => "win7",
            Self::Win81 => "win81",
            Self::Win10 => "win10",
            Self::Win11 => "win11",
        }
    }

    pub const fn is_classic(self) -> bool {
        matches!(
            self,
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000
        )
    }

    pub const fn is_xp(self) -> bool {
        matches!(self, Self::WinXp)
    }

    pub const fn is_modern(self) -> bool {
        matches!(self, Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11)
    }

    pub const fn default_view_mode(self) -> ControlPanelViewMode {
        if self.is_classic() {
            ControlPanelViewMode::ClassicIcons
        } else if self.is_xp() {
            ControlPanelViewMode::XpCategory
        } else {
            ControlPanelViewMode::ModernCategory
        }
    }
}

/// Authentic Windows Control Panel view modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ControlPanelViewMode {
    ClassicIcons,
    ClassicDetails,
    XpCategory,
    ModernCategory,
    ModernLargeIcons,
    ModernSmallIcons,
}

/// Action returned by `ControlPanelState::handle_click` and `handle_double_click`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlPanelAction {
    None,
    OpenCpl {
        cpl_file: &'static str,
        applet_id: &'static str,
        title: &'static str,
        task_args: Option<&'static str>,
    },
    SwitchView(ControlPanelViewMode),
    EnterCategory(usize),
    BackToHome,
    OpenExternal(&'static str),
}

/// Interactive Control Panel state machine.
///
/// PORT-REF: control.exe:shell32/cpview.cpp:CCplView
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPanelState {
    pub edition: ControlPanelEdition,
    pub view_mode: ControlPanelViewMode,
    pub active_category: Option<usize>,
    pub search_query: String,
    pub selected_applet: Option<String>,
    pub hovered_hit: Option<HitTarget>,
    pub view_menu_open: bool,
    pub scroll_y: i32,
}

impl ControlPanelState {
    pub fn new(edition: ControlPanelEdition) -> Self {
        Self {
            edition,
            view_mode: edition.default_view_mode(),
            active_category: None,
            search_query: String::new(),
            selected_applet: None,
            hovered_hit: None,
            view_menu_open: false,
            scroll_y: 0,
        }
    }

    pub fn set_edition(&mut self, edition: ControlPanelEdition) {
        self.edition = edition;
        self.view_mode = edition.default_view_mode();
        self.active_category = None;
        self.selected_applet = None;
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    pub fn set_view_mode(&mut self, mode: ControlPanelViewMode) {
        self.view_mode = mode;
        self.active_category = None;
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    pub fn enter_category(&mut self, category_index: usize) {
        self.active_category = Some(category_index);
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    pub fn navigate_home(&mut self) {
        self.active_category = None;
        self.view_menu_open = false;
        self.scroll_y = 0;
    }

    pub fn set_search(&mut self, query: impl Into<String>) {
        self.search_query = query.into();
        self.scroll_y = 0;
    }

    pub fn select_applet(&mut self, applet_id: Option<&str>) {
        self.selected_applet = applet_id.map(|s| s.to_string());
    }

    pub fn layout(&self, viewport: Rect) -> ControlPanelLayout {
        compute_layout(self, viewport)
    }

    pub fn hit_test(&self, viewport: Rect, x: i32, y: i32) -> Option<HitTarget> {
        self.layout(viewport).hit_test(x, y)
    }

    /// Process a single primary click at `(x, y)`.
    ///
    /// Classic `SysListView32` selects an applet on single click and opens it on
    /// double click; XP/Modern category links, tasks, and Modern icon items open
    /// on single click.
    pub fn handle_click(&mut self, viewport: Rect, x: i32, y: i32) -> ControlPanelAction {
        let hit = self.hit_test(viewport, x, y);
        match hit {
            Some(HitTarget::ToggleViewDropdown) => {
                self.view_menu_open = !self.view_menu_open;
                ControlPanelAction::None
            }
            Some(HitTarget::SwitchView(mode)) => {
                self.set_view_mode(mode);
                ControlPanelAction::SwitchView(mode)
            }
            Some(HitTarget::Category(idx)) => {
                self.enter_category(idx);
                ControlPanelAction::EnterCategory(idx)
            }
            Some(HitTarget::BackToHome) => {
                self.navigate_home();
                ControlPanelAction::BackToHome
            }
            Some(HitTarget::CategoryTask {
                cpl_file,
                applet_id,
                title,
                task_args,
            }) => {
                self.view_menu_open = false;
                ControlPanelAction::OpenCpl {
                    cpl_file,
                    applet_id,
                    title,
                    task_args,
                }
            }
            Some(HitTarget::ExternalLink(label)) => {
                self.view_menu_open = false;
                ControlPanelAction::OpenExternal(label)
            }
            Some(HitTarget::Applet {
                applet_id,
                cpl_file,
                title,
            }) => {
                self.view_menu_open = false;
                self.selected_applet = Some(applet_id.to_string());
                match self.view_mode {
                    ControlPanelViewMode::ClassicIcons | ControlPanelViewMode::ClassicDetails => {
                        ControlPanelAction::None
                    }
                    _ => ControlPanelAction::OpenCpl {
                        cpl_file,
                        applet_id,
                        title,
                        task_args: None,
                    },
                }
            }
            None => {
                self.view_menu_open = false;
                self.selected_applet = None;
                ControlPanelAction::None
            }
        }
    }

    /// Process a double click at `(x, y)` (launches `.cpl` in Classic icon/details views).
    pub fn handle_double_click(&mut self, viewport: Rect, x: i32, y: i32) -> ControlPanelAction {
        let hit = self.hit_test(viewport, x, y);
        if let Some(HitTarget::Applet {
            applet_id,
            cpl_file,
            title,
        }) = hit
        {
            self.selected_applet = Some(applet_id.to_string());
            return ControlPanelAction::OpenCpl {
                cpl_file,
                applet_id,
                title,
                task_args: None,
            };
        }
        self.handle_click(viewport, x, y)
    }

    pub fn emit_draw_calls(&self, viewport: Rect) -> Vec<DrawCall> {
        emit_draw_calls(self, viewport)
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        render_control_panel_rgba32(self, width, height)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VP_800X600: Rect = Rect::new(0, 0, 800, 600);

    fn assert_no_overlaps(rects: &[Rect], label: &str) {
        for i in 0..rects.len() {
            for j in (i + 1)..rects.len() {
                assert!(
                    !rects[i].intersects(rects[j]),
                    "{}: cell {} ({:?}) overlaps cell {} ({:?})",
                    label,
                    i,
                    rects[i],
                    j,
                    rects[j]
                );
            }
        }
    }

    #[test]
    fn classic_editions_render_multi_column_75x75_grid_without_overlaps_or_descriptions() {
        for edition in [
            ControlPanelEdition::Win95,
            ControlPanelEdition::Win98,
            ControlPanelEdition::WinMe,
            ControlPanelEdition::WinNt4,
            ControlPanelEdition::Win2000,
        ] {
            let state = ControlPanelState::new(edition);
            assert_eq!(state.view_mode, ControlPanelViewMode::ClassicIcons);
            let layout = state.layout(VP_800X600);
            assert!(
                layout.column_count >= 6,
                "{:?} should have >= 6 columns on 800x600, got {}",
                edition,
                layout.column_count
            );

            let rects = layout.primary_cell_rects();
            assert!(!rects.is_empty());
            assert_no_overlaps(&rects, edition.icon_folder());

            if let ControlPanelBodyLayout::ClassicIcons { cells, .. } = &layout.body {
                let mut distinct_x: Vec<i32> = cells.iter().map(|c| c.cell_rect.x).collect();
                distinct_x.sort();
                distinct_x.dedup();
                assert!(distinct_x.len() >= 2, "{:?} must span >= 2 X columns", edition);

                for cell in cells {
                    assert_eq!(cell.cell_rect.w, CLASSIC_CELL_W);
                    assert_eq!(cell.cell_rect.h, CLASSIC_CELL_H);
                    assert_eq!(cell.icon_rect.w, 32);
                    assert_eq!(cell.icon_rect.h, 32);
                    // Icon labels must NEVER cram descriptions/comments into the label.
                    assert!(
                        !cell.label.contains('.'),
                        "classic icon label should be official name only, got {:?}",
                        cell.label
                    );
                }
            } else {
                panic!("expected ClassicIcons body for {:?}", edition);
            }
        }
    }

    #[test]
    fn classic_details_view_has_name_and_comments_columns() {
        let mut state = ControlPanelState::new(ControlPanelEdition::Win2000);
        state.set_view_mode(ControlPanelViewMode::ClassicDetails);
        let layout = state.layout(VP_800X600);
        assert_eq!(layout.column_count, 2);

        if let ControlPanelBodyLayout::ClassicDetails { columns, rows, .. } = &layout.body {
            assert_eq!(columns.len(), 2);
            assert_eq!(columns[0].title, "Name");
            assert_eq!(columns[1].title, "Comments");
            assert!(!rows.is_empty());
            assert_no_overlaps(&layout.primary_cell_rects(), "classic_details");
        } else {
            panic!("expected ClassicDetails body");
        }
    }

    #[test]
    fn xp_category_view_has_10_categories_2_columns_and_switches_to_classic() {
        let mut state = ControlPanelState::new(ControlPanelEdition::WinXp);
        assert_eq!(state.view_mode, ControlPanelViewMode::XpCategory);
        let layout = state.layout(VP_800X600);
        assert_eq!(layout.column_count, 2);

        let (switch_pt, first_cat_pt) = match &layout.body {
            ControlPanelBodyLayout::XpCategoryHome {
                tasks_pane,
                directive_text,
                categories,
                ..
            } => {
                assert_eq!(*directive_text, "Pick a category");
                assert_eq!(categories.len(), 10);
                assert_no_overlaps(&layout.primary_cell_rects(), "xp_categories");

                let col0_x = categories[0].cell_rect.x;
                let col1_x = categories[1].cell_rect.x;
                assert!(col1_x > col0_x, "XP categories must lay out in 2 columns");
                assert_eq!(categories[0].icon_rect.w, 48);
                assert_eq!(categories[0].icon_rect.h, 48);

                let switch_link = &tasks_pane.cards[0].links[0];
                assert_eq!(switch_link.label, "Switch to Classic View");
                let sx = switch_link.rect.x + 4;
                let sy = switch_link.rect.y + 4;
                let cx = categories[0].cell_rect.x + 10;
                let cy = categories[0].cell_rect.y + 10;
                ((sx, sy), (cx, cy))
            }
            _ => panic!("expected XpCategoryHome"),
        };

        // Drill into Appearance and Themes.
        let action = state.handle_click(VP_800X600, first_cat_pt.0, first_cat_pt.1);
        assert_eq!(action, ControlPanelAction::EnterCategory(0));
        let detail_layout = state.layout(VP_800X600);
        assert_eq!(detail_layout.column_count, 2);
        if let ControlPanelBodyLayout::XpCategoryDetail { detail, .. } = &detail_layout.body {
            assert_eq!(detail.banner_title, "Appearance and Themes");
            assert_eq!(detail.tasks_header_text, "Pick a task...");
            assert_eq!(detail.applets_header_text, "or pick a Control Panel icon");
            assert!(!detail.tasks.is_empty());
            assert!(!detail.applets.is_empty());
            assert_no_overlaps(&detail_layout.primary_cell_rects(), "xp_detail_applets");
        } else {
            panic!("expected XpCategoryDetail");
        }

        // Go home and switch to Classic View.
        state.navigate_home();
        let sw_action = state.handle_click(VP_800X600, switch_pt.0, switch_pt.1);
        assert_eq!(
            sw_action,
            ControlPanelAction::SwitchView(ControlPanelViewMode::ClassicIcons)
        );
        let classic_layout = state.layout(VP_800X600);
        assert!(classic_layout.column_count >= 5);
        assert_no_overlaps(&classic_layout.primary_cell_rects(), "xp_classic_grid");
    }

    #[test]
    fn modern_control_panel_supports_category_large_and_small_multi_column_views() {
        for edition in [
            ControlPanelEdition::Win7,
            ControlPanelEdition::Win81,
            ControlPanelEdition::Win10,
            ControlPanelEdition::Win11,
        ] {
            let mut state = ControlPanelState::new(edition);
            assert_eq!(state.view_mode, ControlPanelViewMode::ModernCategory);

            let cat_layout = state.layout(VP_800X600);
            assert_eq!(cat_layout.column_count, 2);
            let btn_pt = match &cat_layout.body {
                ControlPanelBodyLayout::ModernCategoryHome {
                    header, categories, ..
                } => {
                    assert_eq!(header.title_text, "Adjust your computer's settings");
                    assert_eq!(header.view_by_current_label, "Category");
                    assert_eq!(categories.len(), 8);
                    assert_no_overlaps(&cat_layout.primary_cell_rects(), edition.icon_folder());
                    assert!(categories[1].cell_rect.x > categories[0].cell_rect.x);
                    (
                        header.view_by_button_rect.x + 8,
                        header.view_by_button_rect.y + 8,
                    )
                }
                _ => panic!("expected ModernCategoryHome"),
            };

            // Open "View by:" dropdown and switch to Large icons.
            state.handle_click(VP_800X600, btn_pt.0, btn_pt.1);
            assert!(state.view_menu_open);
            let menu_layout = state.layout(VP_800X600);
            let large_pt = match &menu_layout.body {
                ControlPanelBodyLayout::ModernCategoryHome { header, .. } => {
                    let opt = &header.view_menu_options[1];
                    assert_eq!(opt.label, "Large icons");
                    (opt.rect.x + 8, opt.rect.y + 8)
                }
                _ => panic!("expected ModernCategoryHome with open menu"),
            };

            let act = state.handle_click(VP_800X600, large_pt.0, large_pt.1);
            assert_eq!(
                act,
                ControlPanelAction::SwitchView(ControlPanelViewMode::ModernLargeIcons)
            );
            let large_layout = state.layout(VP_800X600);
            assert!(large_layout.column_count >= 3);
            assert_no_overlaps(&large_layout.primary_cell_rects(), "modern_large_icons");

            // Switch to Small icons.
            state.set_view_mode(ControlPanelViewMode::ModernSmallIcons);
            let small_layout = state.layout(VP_800X600);
            assert!(small_layout.column_count >= 3);
            assert_no_overlaps(&small_layout.primary_cell_rects(), "modern_small_icons");
        }
    }

    #[test]
    fn click_to_open_cpl_and_search_filter_work() {
        let mut state = ControlPanelState::new(ControlPanelEdition::Win98);
        let layout = state.layout(VP_800X600);
        let first_cell = match &layout.body {
            ControlPanelBodyLayout::ClassicIcons { cells, .. } => cells[0].clone(),
            _ => panic!("expected ClassicIcons"),
        };
        let cx = first_cell.cell_rect.x + 10;
        let cy = first_cell.cell_rect.y + 10;

        // Single click selects; double click launches .cpl.
        assert_eq!(state.handle_click(VP_800X600, cx, cy), ControlPanelAction::None);
        assert_eq!(
            state.selected_applet.as_deref(),
            Some(first_cell.applet_id)
        );
        assert_eq!(
            state.handle_double_click(VP_800X600, cx, cy),
            ControlPanelAction::OpenCpl {
                cpl_file: first_cell.cpl_file,
                applet_id: first_cell.applet_id,
                title: first_cell.label,
                task_args: None,
            }
        );

        // Search filter narrows results cleanly.
        let mut xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        xp.set_search("display");
        let filtered_layout = xp.layout(VP_800X600);
        if let ControlPanelBodyLayout::ClassicIcons { cells, .. } = &filtered_layout.body {
            assert!(cells.iter().any(|c| c.cpl_file == "desk.cpl"));
            assert!(cells.len() < WINXP_APPLETS.len());
        } else {
            panic!("expected search results in ClassicIcons grid");
        }
    }

    #[test]
    fn draw_calls_and_rgba32_render_authentic_palettes_for_all_editions() {
        for edition in ControlPanelEdition::ALL {
            let state = ControlPanelState::new(edition);
            let calls = state.emit_draw_calls(VP_800X600);
            assert!(!calls.is_empty());

            // Verify real icon paths.
            let icon_calls: Vec<&str> = calls
                .iter()
                .filter_map(|c| match c {
                    DrawCall::Icon { path, .. } => Some(path.as_str()),
                    _ => None,
                })
                .collect();
            assert!(!icon_calls.is_empty());
            let prefix = format!("icons/windows-real/cpl/{}/", edition.icon_folder());
            for p in icon_calls {
                assert!(p.starts_with(&prefix), "unexpected icon path: {}", p);
            }

            // Render RGBA32 and check non-blank output.
            let buf = state.render_rgba32(800, 600);
            assert_eq!(buf.len(), 800 * 600 * 4);
            let non_white = buf
                .chunks_exact(4)
                .filter(|px| px[0] != 255 || px[1] != 255 || px[2] != 255)
                .count();
            assert!(non_white > 1000, "{:?} rendered blank framebuffer", edition);
        }

        // Verify XP Luna left pane blue gradient (#7BA2E7 at top-left).
        let xp = ControlPanelState::new(ControlPanelEdition::WinXp);
        let xp_buf = xp.render_rgba32(800, 600);
        assert_eq!(xp_buf[0], COLOR_XP_PANE_TOP.r);
        assert_eq!(xp_buf[1], COLOR_XP_PANE_TOP.g);
        assert_eq!(xp_buf[2], COLOR_XP_PANE_TOP.b);

        // Verify Modern Control Panel emits #006E12 green category links and #0066CC blue tasks.
        let win7 = ControlPanelState::new(ControlPanelEdition::Win7);
        let calls = win7.emit_draw_calls(VP_800X600);
        assert!(calls.iter().any(|c| matches!(
            c,
            DrawCall::Text { color, .. } if *color == COLOR_MODERN_CATEGORY_GREEN
        )));
        assert!(calls.iter().any(|c| matches!(
            c,
            DrawCall::Text { color, .. } if *color == COLOR_MODERN_TASK_BLUE
        )));
    }
}
