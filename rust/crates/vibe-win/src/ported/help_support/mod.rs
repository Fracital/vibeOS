#![forbid(unsafe_code)]

//! 1:1 per-edition port of Windows Help and Support (`hh.exe` HTML Help,
//! Windows XP `HelpCtr.exe` Help and Support Center, and Windows 7-11 `HelpPane.exe`).
//!
//! PORT-REF: helpctr.exe:shell/core/hc.cpp:WinMain
//! PORT-REF: helpctr.exe:content/systempages/panels/navbar.xml:TOOLBAR
//! PORT-REF: helpctr.exe:content/systempages/panels/navbar.htm:onClick_Search
//! PORT-REF: helpctr.exe:content/systempages/panels/topics.htm:g_oTaxonomy
//! PORT-REF: helpctr.exe:shell/binarybehaviors/behav_tree.cpp:CPCHBehavior_TREE
//! PORT-REF: helpctr.exe:shell/core/shared.css:.sys-header-bgcolor
//! PORT-REF: hh.exe:hhctrl/frame.cpp:CHHWinType
//! PORT-REF: helppane.exe:pane/view.cpp:CHelpPaneView

pub mod render;
pub mod topics;

pub use render::{
    compute_layout, emit_draw_calls, render_help_support_rgba32, DrawCall, HelpLayout, HitRegion,
    HitTarget, TextAlign, COLOR_AERO_BAR_BOTTOM, COLOR_AERO_BAR_TOP, COLOR_AERO_HEADING,
    COLOR_BLACK, COLOR_CLASSIC_FACE, COLOR_CLASSIC_HEADING, COLOR_CLASSIC_SELECTION,
    COLOR_FLUENT_ACCENT, COLOR_FLUENT_BAR_BG, COLOR_LINK_BLUE, COLOR_WHITE,
    COLOR_XP_GREEN_BTN_BOTTOM, COLOR_XP_GREEN_BTN_TOP, COLOR_XP_HEADER_BG, COLOR_XP_HOMEPAGE_BG,
    COLOR_XP_LHP_BOTTOM, COLOR_XP_LHP_TOP, COLOR_XP_LINK_BLUE, COLOR_XP_TOPPANE_BG,
};
pub use topics::{
    filter_index_entries, find_category, find_topic, search_topics, topics_in_category,
    HelpCategory, HelpTopic, IndexEntry, SearchHit, XpHomeTask, HELP_CATEGORIES, HELP_TOPICS,
    INDEX_ENTRIES, XP_ASSISTANCE_TASKS, XP_PICK_A_TASK_ITEMS,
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

/// Per-edition Windows Help chrome family.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HelpChromeStyle {
    /// Win 95 / 98 / ME / NT4 / 2000 HTML Help (`hh.exe`).
    ClassicHtmlHelp,
    /// Win XP Help and Support Center (`HelpCtr.exe`).
    XpHelpCenter,
    /// Win 7 / 8.1 / 10 / 11 Windows Help and Support (`HelpPane.exe`).
    ModernHelpPane,
}

/// Supported Windows editions for Help and Support.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HelpEdition {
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

impl HelpEdition {
    /// Parse a canonical edition key (such as `"win98"`, `"winxp"`, `"win7"`, `"win11"`).
    pub fn from_edition_key(key: &str) -> Option<Self> {
        match key.trim().to_ascii_lowercase().as_str() {
            "win95" | "windows95" | "95" => Some(Self::Win95),
            "win98" | "windows98" | "98" => Some(Self::Win98),
            "winme" | "windowsme" | "me" => Some(Self::WinMe),
            "winnt4" | "nt4" | "nt" => Some(Self::WinNt4),
            "win2000" | "win2k" | "2000" => Some(Self::Win2000),
            "winxp" | "xp" => Some(Self::WinXp),
            "win7" | "windows7" | "7" => Some(Self::Win7),
            "win81" | "win8.1" | "8.1" => Some(Self::Win81),
            "win10" | "windows10" | "10" => Some(Self::Win10),
            "win11" | "windows11" | "11" => Some(Self::Win11),
            _ => None,
        }
    }

    /// Return the authentic UI chrome family for this edition.
    pub const fn chrome_style(self) -> HelpChromeStyle {
        match self {
            Self::Win95 | Self::Win98 | Self::WinMe | Self::WinNt4 | Self::Win2000 => {
                HelpChromeStyle::ClassicHtmlHelp
            }
            Self::WinXp => HelpChromeStyle::XpHelpCenter,
            Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => {
                HelpChromeStyle::ModernHelpPane
            }
        }
    }

    /// Return the authentic window caption for this edition.
    pub const fn window_title(self) -> &'static str {
        match self {
            Self::Win95 => "Windows Help",
            Self::Win98 => "Windows 98 Help",
            Self::WinMe => "Windows Me Help",
            Self::WinNt4 => "Windows NT Help",
            Self::Win2000 => "Windows 2000 Help",
            Self::WinXp => "Help and Support Center",
            Self::Win7 => "Windows Help and Support",
            Self::Win81 => "Windows Help and Support",
            Self::Win10 => "Get Help - Windows 10",
            Self::Win11 => "Get Help - Windows 11",
        }
    }

    /// Return the executable name associated with this edition's Help host.
    pub const fn executable_name(self) -> &'static str {
        match self.chrome_style() {
            HelpChromeStyle::ClassicHtmlHelp => "hh.exe",
            HelpChromeStyle::XpHelpCenter => "HelpCtr.exe",
            HelpChromeStyle::ModernHelpPane => "HelpPane.exe",
        }
    }
}

/// Active navigation tab in classic HTML Help (`hh.exe`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClassicNavTab {
    Contents,
    Index,
    Search,
}

/// Active view mode in Windows XP Help and Support Center (`HelpCtr.exe`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum XpViewMode {
    Home,
    Topic(&'static str),
    Index,
    Favorites,
    History,
    Support,
    Options,
    SearchResults,
}

/// Active view mode in Windows 7-11 `HelpPane.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ModernViewMode {
    Home,
    BrowseCategories,
    Category(&'static str),
    Topic(&'static str),
    SearchResults,
}

/// Snapshot of a single navigation location for Back / Forward / History.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NavEntry {
    pub topic_id: Option<&'static str>,
    pub xp_view: XpViewMode,
    pub modern_view: ModernViewMode,
}

/// Keyboard input events handled by `HelpSupportState::handle_key`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelpKey {
    Char(char),
    Backspace,
    Enter,
    Escape,
    AltLeft,
    AltRight,
    Home,
    PageUp,
    PageDown,
}

/// Semantic action returned after handling a click or key event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HelpAction {
    NavigatedTopic(&'static str),
    NavigatedHome,
    NavigatedBack,
    NavigatedForward,
    ToggledNavPane(bool),
    SwitchedClassicTab(ClassicNavTab),
    ToggledCategory(&'static str, bool),
    OpenedCategory(&'static str),
    RanSearch(usize),
    ToggledFavorite(&'static str, bool),
    ChangedXpView(XpViewMode),
    ChangedFontStep(i8),
    FocusedSearch,
    Scrolled(i32),
}

/// Full interactive state machine for Windows Help and Support across all editions.
#[derive(Debug, Clone)]
pub struct HelpSupportState {
    pub edition: HelpEdition,
    pub viewport_w: i32,
    pub viewport_h: i32,
    pub nav_pane_visible: bool,
    pub classic_tab: ClassicNavTab,
    pub xp_view: XpViewMode,
    pub modern_view: ModernViewMode,
    pub current_topic: &'static str,
    pub expanded_categories: Vec<&'static str>,
    pub history: Vec<NavEntry>,
    pub history_index: usize,
    pub favorites: Vec<&'static str>,
    pub search_query: String,
    pub search_results: Vec<SearchHit>,
    pub search_focused: bool,
    pub index_filter: String,
    pub scroll_y: i32,
    pub status_message: String,
    pub options_open: bool,
    pub font_scale_step: i8,
}

impl HelpSupportState {
    /// Construct an initial Help and Support state for the given Windows edition.
    pub fn new(edition: HelpEdition) -> Self {
        let initial_topic = "welcome_windows";
        let (xp_view, modern_view, initial_entry_topic) = match edition.chrome_style() {
            HelpChromeStyle::ClassicHtmlHelp => {
                (XpViewMode::Topic(initial_topic), ModernViewMode::Topic(initial_topic), Some(initial_topic))
            }
            HelpChromeStyle::XpHelpCenter => {
                (XpViewMode::Home, ModernViewMode::Home, None)
            }
            HelpChromeStyle::ModernHelpPane => {
                (XpViewMode::Home, ModernViewMode::Home, None)
            }
        };

        let initial_entry = NavEntry {
            topic_id: initial_entry_topic,
            xp_view,
            modern_view,
        };

        Self {
            edition,
            viewport_w: 760,
            viewport_h: 520,
            nav_pane_visible: true,
            classic_tab: ClassicNavTab::Contents,
            xp_view,
            modern_view,
            current_topic: initial_topic,
            expanded_categories: vec!["getting_started", "windows_explorer"],
            history: vec![initial_entry],
            history_index: 0,
            favorites: vec!["welcome_windows", "keyboard_shortcuts"],
            search_query: String::new(),
            search_results: Vec::new(),
            search_focused: false,
            index_filter: String::new(),
            scroll_y: 0,
            status_message: format!("Ready - {}", edition.window_title()),
            options_open: false,
            font_scale_step: 0,
        }
    }

    /// Update viewport dimensions used for click hit-testing.
    pub fn set_viewport(&mut self, width: i32, height: i32) {
        self.viewport_w = width.max(320);
        self.viewport_h = height.max(240);
    }

    fn push_history(&mut self, entry: NavEntry) {
        if self.history.get(self.history_index) == Some(&entry) {
            return;
        }
        self.history.truncate(self.history_index + 1);
        self.history.push(entry);
        self.history_index = self.history.len() - 1;
    }

    fn apply_history_entry(&mut self, entry: NavEntry) {
        if let Some(topic_id) = entry.topic_id {
            self.current_topic = topic_id;
        }
        self.xp_view = entry.xp_view;
        self.modern_view = entry.modern_view;
        self.scroll_y = 0;
        self.options_open = false;
    }

    /// Whether Back navigation is currently available.
    pub fn can_go_back(&self) -> bool {
        self.history_index > 0
    }

    /// Whether Forward navigation is currently available.
    pub fn can_go_forward(&self) -> bool {
        self.history_index + 1 < self.history.len()
    }

    /// Navigate backward one entry in session history.
    pub fn go_back(&mut self) -> bool {
        if !self.can_go_back() {
            return false;
        }
        self.history_index -= 1;
        let entry = self.history[self.history_index].clone();
        self.apply_history_entry(entry);
        self.status_message = "Navigated back".to_string();
        true
    }

    /// Navigate forward one entry in session history.
    pub fn go_forward(&mut self) -> bool {
        if !self.can_go_forward() {
            return false;
        }
        self.history_index += 1;
        let entry = self.history[self.history_index].clone();
        self.apply_history_entry(entry);
        self.status_message = "Navigated forward".to_string();
        true
    }

    /// Jump to a specific index in session history (used by XP History pane).
    pub fn go_to_history_index(&mut self, index: usize) -> bool {
        if index >= self.history.len() {
            return false;
        }
        self.history_index = index;
        let entry = self.history[index].clone();
        self.apply_history_entry(entry);
        self.status_message = "Navigated to history entry".to_string();
        true
    }

    /// Navigate to a specific help article by ID and push it to navigation history.
    pub fn navigate_to_topic(&mut self, topic_id: &'static str) -> bool {
        let Some(topic) = find_topic(topic_id) else {
            return false;
        };
        self.current_topic = topic.id;
        if !self.expanded_categories.contains(&topic.category_id) {
            self.expanded_categories.push(topic.category_id);
        }
        self.xp_view = XpViewMode::Topic(topic.id);
        self.modern_view = ModernViewMode::Topic(topic.id);
        self.scroll_y = 0;
        self.options_open = false;
        self.status_message = format!("Viewing: {}", topic.title);
        self.push_history(NavEntry {
            topic_id: Some(topic.id),
            xp_view: self.xp_view,
            modern_view: self.modern_view,
        });
        true
    }

    /// Return to the edition's Home page (or Welcome topic in classic HTML Help).
    pub fn navigate_home(&mut self) {
        self.scroll_y = 0;
        self.options_open = false;
        match self.edition.chrome_style() {
            HelpChromeStyle::ClassicHtmlHelp => {
                let _ = self.navigate_to_topic("welcome_windows");
            }
            HelpChromeStyle::XpHelpCenter => {
                self.xp_view = XpViewMode::Home;
                self.status_message = "Help and Support Center Home".to_string();
                self.push_history(NavEntry {
                    topic_id: None,
                    xp_view: XpViewMode::Home,
                    modern_view: self.modern_view,
                });
            }
            HelpChromeStyle::ModernHelpPane => {
                self.modern_view = ModernViewMode::Home;
                self.status_message = "Windows Help and Support Home".to_string();
                self.push_history(NavEntry {
                    topic_id: None,
                    xp_view: self.xp_view,
                    modern_view: ModernViewMode::Home,
                });
            }
        }
    }

    /// Toggle visibility of the left navigation pane (classic `Hide` / `Show`).
    pub fn toggle_nav_pane(&mut self) -> bool {
        self.nav_pane_visible = !self.nav_pane_visible;
        self.status_message = if self.nav_pane_visible {
            "Navigation pane shown".to_string()
        } else {
            "Navigation pane hidden".to_string()
        };
        self.nav_pane_visible
    }

    /// Switch the active tab in classic HTML Help (`Contents`, `Index`, `Search`).
    pub fn set_classic_tab(&mut self, tab: ClassicNavTab) {
        self.classic_tab = tab;
        self.nav_pane_visible = true;
        self.search_focused = matches!(tab, ClassicNavTab::Index | ClassicNavTab::Search);
    }

    /// Check whether a category node is expanded in the topic tree.
    pub fn is_category_expanded(&self, category_id: &str) -> bool {
        self.expanded_categories.contains(&category_id)
    }

    /// Expand or collapse a category node in the topic tree. Returns the new expanded state.
    pub fn toggle_category(&mut self, category_id: &'static str) -> bool {
        if let Some(pos) = self
            .expanded_categories
            .iter()
            .position(|&id| id == category_id)
        {
            self.expanded_categories.remove(pos);
            false
        } else {
            self.expanded_categories.push(category_id);
            true
        }
    }

    /// Set the search query string and immediately refresh live search results.
    pub fn set_search_query(&mut self, query: &str) {
        self.search_query = query.to_string();
        self.search_results = search_topics(&self.search_query);
    }

    /// Execute search for the current query and open the edition's Search Results view.
    pub fn run_search(&mut self) -> usize {
        self.search_results = search_topics(&self.search_query);
        let count = self.search_results.len();
        self.scroll_y = 0;

        match self.edition.chrome_style() {
            HelpChromeStyle::ClassicHtmlHelp => {
                self.classic_tab = ClassicNavTab::Search;
                self.nav_pane_visible = true;
                if let Some(first) = self.search_results.first() {
                    let topic_id = first.topic_id;
                    let _ = self.navigate_to_topic(topic_id);
                }
            }
            HelpChromeStyle::XpHelpCenter => {
                self.xp_view = XpViewMode::SearchResults;
                if let Some(first) = self.search_results.first() {
                    self.current_topic = first.topic_id;
                }
                self.push_history(NavEntry {
                    topic_id: self.search_results.first().map(|h| h.topic_id),
                    xp_view: XpViewMode::SearchResults,
                    modern_view: self.modern_view,
                });
            }
            HelpChromeStyle::ModernHelpPane => {
                self.modern_view = ModernViewMode::SearchResults;
                self.push_history(NavEntry {
                    topic_id: None,
                    xp_view: self.xp_view,
                    modern_view: ModernViewMode::SearchResults,
                });
            }
        }

        self.status_message = format!("Search found {} topic(s)", count);
        count
    }

    /// Append a character to the active search or index filter box and update results live.
    pub fn push_search_char(&mut self, ch: char) {
        if self.edition.chrome_style() == HelpChromeStyle::ClassicHtmlHelp
            && self.classic_tab == ClassicNavTab::Index
        {
            self.index_filter.push(ch);
        } else {
            self.search_query.push(ch);
            self.search_results = search_topics(&self.search_query);
        }
    }

    /// Remove the last character from the active search or index filter box.
    pub fn backspace_search(&mut self) {
        if self.edition.chrome_style() == HelpChromeStyle::ClassicHtmlHelp
            && self.classic_tab == ClassicNavTab::Index
        {
            self.index_filter.pop();
        } else {
            self.search_query.pop();
            self.search_results = search_topics(&self.search_query);
        }
    }

    /// Toggle whether `topic_id` is saved in Favorites. Returns `true` if now in Favorites.
    pub fn toggle_favorite(&mut self, topic_id: &'static str) -> bool {
        if let Some(pos) = self.favorites.iter().position(|&id| id == topic_id) {
            self.favorites.remove(pos);
            self.status_message = "Removed from Favorites".to_string();
            false
        } else if find_topic(topic_id).is_some() {
            self.favorites.push(topic_id);
            self.status_message = "Added to Favorites".to_string();
            true
        } else {
            false
        }
    }

    /// Switch XP Help and Support Center to a top-bar section (`Index`, `Favorites`, `History`, `Support`, `Options`).
    pub fn open_xp_section(&mut self, mode: XpViewMode) {
        self.xp_view = mode;
        self.scroll_y = 0;
        self.push_history(NavEntry {
            topic_id: Some(self.current_topic),
            xp_view: mode,
            modern_view: self.modern_view,
        });
    }

    /// Open Browse Help categories in Windows 7-11 `HelpPane.exe`.
    pub fn open_modern_browse(&mut self) {
        self.modern_view = ModernViewMode::BrowseCategories;
        self.scroll_y = 0;
        self.push_history(NavEntry {
            topic_id: None,
            xp_view: self.xp_view,
            modern_view: ModernViewMode::BrowseCategories,
        });
    }

    /// Open a category page in Windows 7-11 `HelpPane.exe`.
    pub fn open_modern_category(&mut self, category_id: &'static str) -> bool {
        if find_category(category_id).is_none() {
            return false;
        }
        self.modern_view = ModernViewMode::Category(category_id);
        self.scroll_y = 0;
        self.push_history(NavEntry {
            topic_id: None,
            xp_view: self.xp_view,
            modern_view: ModernViewMode::Category(category_id),
        });
        true
    }

    /// Scroll the active article viewer vertically.
    pub fn scroll(&mut self, delta_y: i32) {
        self.scroll_y = (self.scroll_y + delta_y).clamp(0, 600);
    }

    /// Handle a mouse click at client coordinates `(x, y)` using the computed edition layout.
    pub fn handle_click(&mut self, x: i32, y: i32) -> Option<HelpAction> {
        let layout = compute_layout(self, self.viewport_w, self.viewport_h);
        if let Some(target) = layout.hit_test(x, y) {
            self.dispatch_hit_target(target)
        } else {
            self.options_open = false;
            self.search_focused = false;
            None
        }
    }

    /// Dispatch a hit target directly.
    pub fn dispatch_hit_target(&mut self, target: HitTarget) -> Option<HelpAction> {
        if target != HitTarget::ToolbarOptions {
            self.options_open = false;
        }
        if !matches!(
            target,
            HitTarget::SearchInput
                | HitTarget::ClassicTab(ClassicNavTab::Index)
                | HitTarget::ClassicTab(ClassicNavTab::Search)
        ) {
            self.search_focused = false;
        }
        match target {
            HitTarget::ToolbarBack => {
                if self.go_back() {
                    Some(HelpAction::NavigatedBack)
                } else {
                    None
                }
            }
            HitTarget::ToolbarForward => {
                if self.go_forward() {
                    Some(HelpAction::NavigatedForward)
                } else {
                    None
                }
            }
            HitTarget::ToolbarHome => {
                self.navigate_home();
                Some(HelpAction::NavigatedHome)
            }
            HitTarget::ToolbarHideShow => {
                let visible = self.toggle_nav_pane();
                Some(HelpAction::ToggledNavPane(visible))
            }
            HitTarget::ToolbarOptions => {
                if self.edition.chrome_style() == HelpChromeStyle::XpHelpCenter {
                    self.open_xp_section(XpViewMode::Options);
                    Some(HelpAction::ChangedXpView(XpViewMode::Options))
                } else {
                    self.options_open = !self.options_open;
                    self.status_message = if self.options_open {
                        "Options menu opened".to_string()
                    } else {
                        "Options menu closed".to_string()
                    };
                    Some(HelpAction::ChangedFontStep(self.font_scale_step))
                }
            }
            HitTarget::ToolbarBrowse => {
                self.open_modern_browse();
                Some(HelpAction::OpenedCategory("all"))
            }
            HitTarget::XpNavIndex => {
                self.open_xp_section(XpViewMode::Index);
                Some(HelpAction::ChangedXpView(XpViewMode::Index))
            }
            HitTarget::XpNavFavorites => {
                self.open_xp_section(XpViewMode::Favorites);
                Some(HelpAction::ChangedXpView(XpViewMode::Favorites))
            }
            HitTarget::XpNavHistory => {
                self.open_xp_section(XpViewMode::History);
                Some(HelpAction::ChangedXpView(XpViewMode::History))
            }
            HitTarget::XpNavSupport => {
                self.open_xp_section(XpViewMode::Support);
                Some(HelpAction::ChangedXpView(XpViewMode::Support))
            }
            HitTarget::ClassicTab(tab) => {
                self.set_classic_tab(tab);
                Some(HelpAction::SwitchedClassicTab(tab))
            }
            HitTarget::SearchInput => {
                self.search_focused = true;
                Some(HelpAction::FocusedSearch)
            }
            HitTarget::SearchSubmit => {
                let count = self.run_search();
                Some(HelpAction::RanSearch(count))
            }
            HitTarget::CategoryToggle(cat_id) => {
                let expanded = self.toggle_category(cat_id);
                Some(HelpAction::ToggledCategory(cat_id, expanded))
            }
            HitTarget::CategoryOpen(cat_id) => {
                if self.open_modern_category(cat_id) {
                    Some(HelpAction::OpenedCategory(cat_id))
                } else {
                    None
                }
            }
            HitTarget::TopicLink(topic_id) => {
                if self.navigate_to_topic(topic_id) {
                    Some(HelpAction::NavigatedTopic(topic_id))
                } else {
                    None
                }
            }
            HitTarget::FavoriteToggle(topic_id) => {
                let saved = self.toggle_favorite(topic_id);
                Some(HelpAction::ToggledFavorite(topic_id, saved))
            }
            HitTarget::HistoryEntry(idx) => {
                if self.go_to_history_index(idx) {
                    Some(HelpAction::NavigatedTopic(self.current_topic))
                } else {
                    None
                }
            }
            HitTarget::OptionFontStep(step) => {
                self.font_scale_step = step.clamp(-1, 1);
                self.status_message = format!("Font size step set to {}", self.font_scale_step);
                Some(HelpAction::ChangedFontStep(self.font_scale_step))
            }
        }
    }

    /// Handle keyboard shortcuts and search input typing.
    pub fn handle_key(&mut self, key: HelpKey) -> Option<HelpAction> {
        match key {
            HelpKey::AltLeft => {
                if self.go_back() {
                    Some(HelpAction::NavigatedBack)
                } else {
                    None
                }
            }
            HelpKey::AltRight => {
                if self.go_forward() {
                    Some(HelpAction::NavigatedForward)
                } else {
                    None
                }
            }
            HelpKey::Home => {
                self.navigate_home();
                Some(HelpAction::NavigatedHome)
            }
            HelpKey::PageUp => {
                self.scroll(-80);
                Some(HelpAction::Scrolled(self.scroll_y))
            }
            HelpKey::PageDown => {
                self.scroll(80);
                Some(HelpAction::Scrolled(self.scroll_y))
            }
            HelpKey::Escape => {
                self.search_focused = false;
                self.options_open = false;
                None
            }
            HelpKey::Backspace => {
                self.backspace_search();
                self.search_focused = true;
                let count = if self.edition.chrome_style() == HelpChromeStyle::ClassicHtmlHelp
                    && self.classic_tab == ClassicNavTab::Index
                {
                    filter_index_entries(&self.index_filter).len()
                } else {
                    self.search_results.len()
                };
                Some(HelpAction::RanSearch(count))
            }
            HelpKey::Enter => {
                if self.edition.chrome_style() == HelpChromeStyle::ClassicHtmlHelp
                    && self.classic_tab == ClassicNavTab::Index
                {
                    let first = filter_index_entries(&self.index_filter).first().copied();
                    if let Some(entry) = first {
                        if self.navigate_to_topic(entry.topic_id) {
                            return Some(HelpAction::NavigatedTopic(entry.topic_id));
                        }
                    }
                    self.status_message = "No matching index keywords".to_string();
                    None
                } else {
                    let count = self.run_search();
                    Some(HelpAction::RanSearch(count))
                }
            }
            HelpKey::Char(ch) if !ch.is_control() => {
                self.push_search_char(ch);
                self.search_focused = true;
                let count = if self.edition.chrome_style() == HelpChromeStyle::ClassicHtmlHelp
                    && self.classic_tab == ClassicNavTab::Index
                {
                    filter_index_entries(&self.index_filter).len()
                } else {
                    self.search_results.len()
                };
                Some(HelpAction::RanSearch(count))
            }
            HelpKey::Char(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_pixel(buf: &[u8], width: u32, x: u32, y: u32) -> Rgba {
        let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
        Rgba::new(buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3])
    }

    #[test]
    fn edition_chrome_mapping_and_titles() {
        let classic = [
            HelpEdition::Win95,
            HelpEdition::Win98,
            HelpEdition::WinMe,
            HelpEdition::WinNt4,
            HelpEdition::Win2000,
        ];
        for ed in classic {
            assert_eq!(ed.chrome_style(), HelpChromeStyle::ClassicHtmlHelp);
            assert_eq!(ed.executable_name(), "hh.exe");
        }

        assert_eq!(HelpEdition::WinXp.chrome_style(), HelpChromeStyle::XpHelpCenter);
        assert_eq!(HelpEdition::WinXp.executable_name(), "HelpCtr.exe");
        assert_eq!(HelpEdition::WinXp.window_title(), "Help and Support Center");

        for ed in [
            HelpEdition::Win7,
            HelpEdition::Win81,
            HelpEdition::Win10,
            HelpEdition::Win11,
        ] {
            assert_eq!(ed.chrome_style(), HelpChromeStyle::ModernHelpPane);
            assert_eq!(ed.executable_name(), "HelpPane.exe");
        }

        assert_eq!(HelpEdition::from_edition_key("winxp"), Some(HelpEdition::WinXp));
        assert_eq!(HelpEdition::from_edition_key("win11"), Some(HelpEdition::Win11));
        assert_eq!(HelpEdition::from_edition_key("unknown"), None);
    }

    #[test]
    fn all_topic_cross_links_and_index_entries_are_valid() {
        assert_eq!(HELP_CATEGORIES.len(), 6);
        for topic in HELP_TOPICS {
            assert!(find_category(topic.category_id).is_some());
            assert!(!topic.paragraphs.is_empty());
            for &link in topic.see_also {
                assert!(
                    find_topic(link).is_some(),
                    "broken see_also link '{}' in topic '{}'",
                    link,
                    topic.id
                );
            }
        }
        for entry in INDEX_ENTRIES {
            assert!(find_topic(entry.topic_id).is_some());
        }
        for item in XP_ASSISTANCE_TASKS {
            assert!(find_topic(item.topic_id).is_some());
        }
        for item in XP_PICK_A_TASK_ITEMS {
            assert!(find_topic(item.topic_id).is_some());
        }
    }

    #[test]
    fn history_back_forward_and_branch_truncation() {
        let mut state = HelpSupportState::new(HelpEdition::Win98);
        assert!(!state.can_go_back());
        assert!(!state.can_go_forward());

        assert!(state.navigate_to_topic("explorer_basics"));
        assert!(state.navigate_to_topic("cmd_basics"));
        assert_eq!(state.current_topic, "cmd_basics");
        assert!(state.can_go_back());

        assert!(state.go_back());
        assert_eq!(state.current_topic, "explorer_basics");
        assert!(state.can_go_forward());

        assert!(state.go_forward());
        assert_eq!(state.current_topic, "cmd_basics");

        assert!(state.go_back());
        assert!(state.navigate_to_topic("system_restore"));
        assert!(!state.can_go_forward());
        assert_eq!(state.current_topic, "system_restore");
    }

    #[test]
    fn classic_hh_toolbar_tabs_tree_and_cross_links() {
        let mut state = HelpSupportState::new(HelpEdition::Win2000);
        state.set_viewport(760, 520);

        // Toggle tree category expand/collapse
        assert!(state.is_category_expanded("getting_started"));
        assert!(!state.toggle_category("getting_started"));
        assert!(!state.is_category_expanded("getting_started"));
        assert!(state.toggle_category("getting_started"));

        // Click Hide button via layout hit region
        let layout = compute_layout(&state, 760, 520);
        let hide_region = layout
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::ToolbarHideShow)
            .expect("Hide toolbar button present");
        let act = state.handle_click(hide_region.rect.x + 5, hide_region.rect.y + 5);
        assert_eq!(act, Some(HelpAction::ToggledNavPane(false)));
        assert!(!state.nav_pane_visible);

        // Click a cross-link in the right article viewer
        let layout2 = compute_layout(&state, 760, 520);
        let link_region = layout2
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::TopicLink("keyboard_shortcuts"))
            .expect("Related Topics cross-link present");
        let act2 = state.handle_click(link_region.rect.x + 5, link_region.rect.y + 5);
        assert_eq!(act2, Some(HelpAction::NavigatedTopic("keyboard_shortcuts")));
        assert_eq!(state.current_topic, "keyboard_shortcuts");

        // Switch to Index and Search tabs
        state.set_classic_tab(ClassicNavTab::Index);
        assert_eq!(state.classic_tab, ClassicNavTab::Index);
        state.set_classic_tab(ClassicNavTab::Search);
        state.set_search_query("ipconfig");
        assert!(state.run_search() >= 1);
        assert_eq!(state.current_topic, "network_diagnostics");
    }

    #[test]
    fn xp_helpctr_luna_two_column_home_and_sections() {
        let mut state = HelpSupportState::new(HelpEdition::WinXp);
        state.set_viewport(800, 560);
        assert_eq!(state.xp_view, XpViewMode::Home);

        let layout = compute_layout(&state, 800, 560);
        // Verify all iconic XP toolbar buttons exist
        for target in [
            HitTarget::ToolbarBack,
            HitTarget::ToolbarForward,
            HitTarget::ToolbarHome,
            HitTarget::XpNavIndex,
            HitTarget::XpNavFavorites,
            HitTarget::XpNavHistory,
            HitTarget::XpNavSupport,
            HitTarget::ToolbarOptions,
            HitTarget::SearchSubmit,
        ] {
            assert!(
                layout.hit_regions.iter().any(|r| r.target == target),
                "missing XP hit target {:?}",
                target
            );
        }

        // Verify 2-column Home has both left topic links and right Ask for assistance / Pick a task links
        assert!(layout
            .hit_regions
            .iter()
            .any(|r| r.target == HitTarget::TopicLink("remote_assistance")));
        assert!(layout
            .hit_regions
            .iter()
            .any(|r| r.target == HitTarget::TopicLink("system_restore")));

        // Click a task link -> opens real article
        let restore_region = layout
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::TopicLink("system_restore"))
            .unwrap();
        let act = state.handle_click(restore_region.rect.x + 5, restore_region.rect.y + 5);
        assert_eq!(act, Some(HelpAction::NavigatedTopic("system_restore")));
        assert_eq!(state.xp_view, XpViewMode::Topic("system_restore"));

        // Add to Favorites and open Favorites pane
        assert!(state.toggle_favorite("system_restore"));
        assert!(state.favorites.contains(&"system_restore"));
        state.open_xp_section(XpViewMode::Favorites);
        assert_eq!(state.xp_view, XpViewMode::Favorites);

        // Home returns to 2-column Home
        state.navigate_home();
        assert_eq!(state.xp_view, XpViewMode::Home);
    }

    #[test]
    fn modern_helppane_search_and_category_navigation() {
        let mut state = HelpSupportState::new(HelpEdition::Win11);
        state.set_viewport(800, 560);
        assert_eq!(state.modern_view, ModernViewMode::Home);

        // Open a category card
        let layout = compute_layout(&state, 800, 560);
        let net_card = layout
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::CategoryOpen("networking"))
            .expect("networking category card present");
        let act = state.handle_click(net_card.rect.x + 10, net_card.rect.y + 10);
        assert_eq!(act, Some(HelpAction::OpenedCategory("networking")));
        assert_eq!(state.modern_view, ModernViewMode::Category("networking"));

        // Live search via keyboard typing + Enter
        for ch in "system restore".chars() {
            state.handle_key(HelpKey::Char(ch));
        }
        let res = state.handle_key(HelpKey::Enter);
        assert!(matches!(res, Some(HelpAction::RanSearch(n)) if n >= 1));
        assert_eq!(state.modern_view, ModernViewMode::SearchResults);
        assert_eq!(state.search_results[0].topic_id, "system_restore");

        // No-match search returns 0
        state.set_search_query("zzzz_nonexistent_term_xyz");
        assert_eq!(state.run_search(), 0);
    }

    #[test]
    fn software_rgba32_renders_authentic_edition_palettes() {
        // Classic Win98: #FFFFFF article area on the right, classic gray #D4D0C8 toolbar
        let classic_state = HelpSupportState::new(HelpEdition::Win98);
        let classic_buf = render_help_support_rgba32(&classic_state, 640, 440);
        assert_eq!(classic_buf.len(), 640 * 440 * 4);
        assert_eq!(sample_pixel(&classic_buf, 640, 2, 2), COLOR_CLASSIC_FACE);
        assert_eq!(sample_pixel(&classic_buf, 640, 620, 400), COLOR_WHITE);

        // Win XP: Luna #003399 search band + green arrow search button
        let xp_state = HelpSupportState::new(HelpEdition::WinXp);
        let xp_buf = render_help_support_rgba32(&xp_state, 720, 480);
        assert_eq!(xp_buf.len(), 720 * 480 * 4);
        assert_eq!(sample_pixel(&xp_buf, 720, 4, 34), COLOR_XP_HEADER_BG);

        // Win 7 Aero + Win 10 Fluent render cleanly with full opacity
        for ed in [HelpEdition::Win7, HelpEdition::Win10] {
            let s = HelpSupportState::new(ed);
            let buf = render_help_support_rgba32(&s, 720, 480);
            assert_eq!(buf.len(), 720 * 480 * 4);
            assert_eq!(sample_pixel(&buf, 720, 10, 470).a, 255);
        }
    }

    #[test]
    fn classic_options_popup_and_font_scale_apply_end_to_end() {
        let mut state = HelpSupportState::new(HelpEdition::Win98);
        state.set_viewport(760, 520);
        assert!(!state.options_open);
        assert_eq!(state.font_scale_step, 0);

        // Click Options button in toolbar
        let layout = compute_layout(&state, 760, 520);
        let opt_btn = layout
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::ToolbarOptions)
            .expect("Options toolbar button present");
        let act = state.handle_click(opt_btn.rect.x + 5, opt_btn.rect.y + 5);
        assert_eq!(act, Some(HelpAction::ChangedFontStep(0)));
        assert!(state.options_open);

        // Popup exposes Font: Large and Home targets on top
        let popup_layout = compute_layout(&state, 760, 520);
        let large_opt = popup_layout
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::OptionFontStep(1))
            .expect("Font: Large popup item present");
        let act_large = state.handle_click(large_opt.rect.x + 8, large_opt.rect.y + 8);
        assert_eq!(act_large, Some(HelpAction::ChangedFontStep(1)));
        assert_eq!(state.font_scale_step, 1);
        assert!(!state.options_open);

        // Verify article heading and body font_size reflect font_scale_step == 1
        let large_layout = compute_layout(&state, 760, 520);
        let has_large_heading = large_layout.draw_calls.iter().any(|c| {
            matches!(
                c,
                DrawCall::Text {
                    text,
                    font_size: 16,
                    bold: true,
                    ..
                } if text.contains("Welcome")
            )
        });
        assert!(has_large_heading, "Large font step must scale article heading to 16px");

        // Re-open Options and dismiss with Escape
        let _ = state.dispatch_hit_target(HitTarget::ToolbarOptions);
        assert!(state.options_open);
        assert_eq!(state.handle_key(HelpKey::Escape), None);
        assert!(!state.options_open);
    }

    #[test]
    fn classic_index_tab_filter_and_enter_navigation() {
        let mut state = HelpSupportState::new(HelpEdition::Win2000);
        state.set_viewport(760, 520);
        state.set_classic_tab(ClassicNavTab::Index);
        assert!(state.search_focused);

        for ch in "ipconfig".chars() {
            let act = state.handle_key(HelpKey::Char(ch));
            assert!(matches!(act, Some(HelpAction::RanSearch(_))));
        }
        assert_eq!(state.index_filter, "ipconfig");
        assert_eq!(state.classic_tab, ClassicNavTab::Index);

        let nav = state.handle_key(HelpKey::Enter);
        assert_eq!(nav, Some(HelpAction::NavigatedTopic("network_diagnostics")));
        assert_eq!(state.current_topic, "network_diagnostics");
        assert_eq!(state.classic_tab, ClassicNavTab::Index);

        // Backspace + non-matching filter shows empty state cleanly
        for ch in "zzzzzz".chars() {
            let _ = state.handle_key(HelpKey::Char(ch));
        }
        assert_eq!(state.handle_key(HelpKey::Enter), None);
        let layout = compute_layout(&state, 760, 520);
        assert!(layout.draw_calls.iter().any(|c| {
            matches!(c, DrawCall::Text { text, .. } if text == "No matching keywords.")
        }));
    }

    #[test]
    fn back_forward_home_and_search_across_all_eras() {
        // XP: Home -> Topic -> Search -> Result -> Back -> Forward -> Home -> History jump
        let mut xp = HelpSupportState::new(HelpEdition::WinXp);
        xp.set_viewport(800, 560);
        assert_eq!(xp.xp_view, XpViewMode::Home);

        assert!(xp.navigate_to_topic("explorer_basics"));
        xp.set_search_query("ipconfig");
        assert!(xp.run_search() >= 1);
        assert_eq!(xp.xp_view, XpViewMode::SearchResults);
        assert!(xp.navigate_to_topic("network_diagnostics"));
        assert_eq!(xp.xp_view, XpViewMode::Topic("network_diagnostics"));

        // Alt+Left goes back to SearchResults, then explorer_basics, then Home
        assert_eq!(xp.handle_key(HelpKey::AltLeft), Some(HelpAction::NavigatedBack));
        assert_eq!(xp.xp_view, XpViewMode::SearchResults);
        assert_eq!(xp.handle_key(HelpKey::AltLeft), Some(HelpAction::NavigatedBack));
        assert_eq!(xp.xp_view, XpViewMode::Topic("explorer_basics"));
        assert_eq!(xp.handle_key(HelpKey::AltLeft), Some(HelpAction::NavigatedBack));
        assert_eq!(xp.xp_view, XpViewMode::Home);

        // Alt+Right goes forward
        assert_eq!(xp.handle_key(HelpKey::AltRight), Some(HelpAction::NavigatedForward));
        assert_eq!(xp.xp_view, XpViewMode::Topic("explorer_basics"));

        // History view renders accurate labels and lets user click entry 0 (Home)
        xp.open_xp_section(XpViewMode::History);
        let hist_layout = compute_layout(&xp, 800, 560);
        assert!(hist_layout.draw_calls.iter().any(|c| {
            matches!(c, DrawCall::Text { text, .. } if text == "1. Home")
        }));
        let entry0 = hist_layout
            .hit_regions
            .iter()
            .find(|r| r.target == HitTarget::HistoryEntry(0))
            .expect("History entry 0 clickable");
        let _ = xp.handle_click(entry0.rect.x + 4, entry0.rect.y + 4);
        assert_eq!(xp.xp_view, XpViewMode::Home);

        // Modern (Win 7 / Win 11): Browse -> Category -> Topic -> Back -> Home
        let mut modern = HelpSupportState::new(HelpEdition::Win7);
        modern.set_viewport(800, 560);
        modern.open_modern_browse();
        assert_eq!(modern.modern_view, ModernViewMode::BrowseCategories);
        assert!(modern.open_modern_category("networking"));
        assert!(modern.navigate_to_topic("internet_connection"));
        assert!(modern.go_back());
        assert_eq!(modern.modern_view, ModernViewMode::Category("networking"));
        assert!(modern.go_forward());
        assert_eq!(modern.modern_view, ModernViewMode::Topic("internet_connection"));
        assert_eq!(modern.handle_key(HelpKey::Home), Some(HelpAction::NavigatedHome));
        assert_eq!(modern.modern_view, ModernViewMode::Home);
    }

    #[test]
    fn text_rects_never_clip_and_scroll_stays_in_bounds_across_all_editions() {
        let all_editions = [
            HelpEdition::Win95,
            HelpEdition::Win98,
            HelpEdition::WinMe,
            HelpEdition::WinNt4,
            HelpEdition::Win2000,
            HelpEdition::WinXp,
            HelpEdition::Win7,
            HelpEdition::Win81,
            HelpEdition::Win10,
            HelpEdition::Win11,
        ];

        for edition in all_editions {
            for (w, h) in [(360, 300), (760, 520)] {
                let mut state = HelpSupportState::new(edition);
                state.set_viewport(w, h);
                state.search_focused = true;
                let layout = compute_layout(&state, w, h);
                for call in &layout.draw_calls {
                    if let DrawCall::Text {
                        rect,
                        font_size,
                        text,
                        ..
                    } = call
                    {
                        assert!(
                            rect.h >= *font_size as i32,
                            "edition {:?} ({}x{}): text '{}' rect.h {} < font_size {}",
                            edition,
                            w,
                            h,
                            text,
                            rect.h,
                            font_size
                        );
                        assert!(
                            rect.x >= 0 && rect.y >= 0 && rect.right() <= w && rect.bottom() <= h,
                            "edition {:?} ({}x{}): text '{}' rect {:?} out of bounds",
                            edition,
                            w,
                            h,
                            text,
                            rect
                        );
                    }
                }

                // Navigate to a topic and scroll down; verify no article text bleeds into header/toolbar
                assert!(state.navigate_to_topic("welcome_windows"));
                state.scroll(60);
                let scrolled = compute_layout(&state, w, h);
                let header_bottom = match edition.chrome_style() {
                    HelpChromeStyle::ClassicHtmlHelp => 36,
                    HelpChromeStyle::XpHelpCenter => 70,
                    HelpChromeStyle::ModernHelpPane => 78,
                };
                for call in &scrolled.draw_calls {
                    if let DrawCall::Text { rect, text, .. } = call {
                        if text.contains("Windows organizes") || text.contains("Related Topics") {
                            assert!(
                                rect.y >= header_bottom,
                                "edition {:?}: scrolled article text '{}' bled into header at y={}",
                                edition,
                                text,
                                rect.y
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn host_text_renderer_receives_exact_font_size_bold_and_centered_y() {
        use std::cell::RefCell;

        thread_local! {
            static RECORDED: RefCell<Vec<(String, i32, i32, f32, bool)>> = const { RefCell::new(Vec::new()) };
        }

        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            x: i32,
            y: i32,
            text: &str,
            _rgba: [u8; 4],
            style: crate::ported::text_render::TextStyle,
            _max_x: i32,
        ) {
            RECORDED.with(|slot| {
                slot.borrow_mut()
                    .push((text.to_string(), x, y, style.size_px, style.bold));
            });
        }

        fn mock_measure(text: &str, style: crate::ported::text_render::TextStyle) -> i32 {
            (text.chars().count() as f32 * style.size_px * 0.55).round() as i32
        }

        RECORDED.with(|slot| slot.borrow_mut().clear());
        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);

        let state = HelpSupportState::new(HelpEdition::WinXp);
        let _ = render_help_support_rgba32(&state, 760, 520);

        RECORDED.with(|slot| {
            let calls = slot.borrow();
            // XP Home toolbar button "Back" is in Rect(6, 4, 46, 22), font_size 10 -> cy = 4 + (22 - 10)/2 = 10
            let back = calls
                .iter()
                .find(|(t, _, _, _, _)| t == "Back")
                .expect("Back button drawn");
            assert_eq!(back.2, 10, "Back button text should be vertically centered at y=10");
            assert_eq!(back.3, 10.0);

            // XP "Pick a Help topic" heading is font_size 13, bold true
            let heading = calls
                .iter()
                .find(|(t, _, _, _, _)| t == "Pick a Help topic")
                .expect("Pick a Help topic heading drawn");
            assert_eq!(heading.3, 13.0);
            assert!(heading.4, "Heading must preserve bold=true");

            // XP "Search" label is in Rect(10, 30, 50, 36), font_size 12, bold true -> cy = 30 + (36 - 12)/2 = 42
            let search = calls
                .iter()
                .find(|(t, _, _, _, _)| t == "Search")
                .expect("Search label drawn");
            assert_eq!(search.2, 42, "Search label should be vertically centered at y=42");
            assert_eq!(search.3, 12.0);
            assert!(search.4);
        });
    }
}
