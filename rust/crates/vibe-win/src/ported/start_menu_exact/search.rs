#![forbid(unsafe_code)]

//! Live Start Menu search filtering, prefix-ahead-of-substring ranking across
//! apps and Control Panel applets (CPLs), Up/Down keyboard selection with Enter
//! launch, Pin/Unpin to Start and Taskbar state toggles, and All Programs
//! cascading submenu navigation for Windows 7, 8.1, 10, and 11.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::ported::start_menu_exact::{StartEra, StartMenuEra};

/// Start Menu eras that expose live instant search filtering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartSearchEra {
    Win7,
    Win81,
    Win10,
    Win11,
}

impl StartSearchEra {
    /// All four live-search Windows eras in chronological order.
    pub const ALL: [StartSearchEra; 4] = [Self::Win7, Self::Win81, Self::Win10, Self::Win11];

    /// Authentic placeholder text displayed in the Start search box for this era.
    pub const fn placeholder(self) -> &'static str {
        match self {
            Self::Win7 => "Search programs and files",
            Self::Win81 => "Search everywhere",
            Self::Win10 => "Type here to search",
            Self::Win11 => "Search for apps, settings, and documents",
        }
    }

    /// Maps a [`StartEra`] to a live-search era when supported.
    pub const fn from_start_era(era: StartEra) -> Option<Self> {
        match era {
            StartEra::Win7Aero => Some(Self::Win7),
            StartEra::Win10 => Some(Self::Win10),
            StartEra::Win11 => Some(Self::Win11),
            StartEra::Win95
            | StartEra::Win98
            | StartEra::WinMe
            | StartEra::WinNt4
            | StartEra::Win2000
            | StartEra::WinXpLuna => None,
        }
    }

    /// Maps a [`StartMenuEra`] to a live-search era when supported.
    pub const fn from_anim_era(era: StartMenuEra) -> Option<Self> {
        match era {
            StartMenuEra::Win7Aero => Some(Self::Win7),
            StartMenuEra::Win81Metro => Some(Self::Win81),
            StartMenuEra::Win10Fluent => Some(Self::Win10),
            StartMenuEra::Win11Mica => Some(Self::Win11),
            StartMenuEra::Win95_98_2k | StartMenuEra::WinXpLuna => None,
        }
    }
}

/// Kind of searchable Start Menu catalog entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StartCatalogKind {
    /// Standard desktop or inbox application.
    App,
    /// Control Panel applet (`.cpl`) or Windows settings item.
    ControlPanel,
    /// Cascading All Programs folder.
    SubmenuFolder,
}

/// Ranking tier for a search match (lower ordinal ranks higher).
///
/// Prefix matches always rank strictly ahead of substring matches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SearchMatchRank {
    /// Exact case-insensitive label match.
    ExactLabel = 0,
    /// Label starts with the query.
    LabelPrefix = 1,
    /// A non-initial word in the label starts with the query.
    WordPrefix = 2,
    /// Launch target or keyword starts with the query.
    TargetOrKeywordPrefix = 3,
    /// Label contains the query as an interior substring.
    LabelSubstring = 4,
    /// Launch target or keyword contains the query as a substring.
    TargetOrKeywordSubstring = 5,
}

impl SearchMatchRank {
    /// Returns true if this match is a prefix-tier match rather than a substring match.
    pub const fn is_prefix(self) -> bool {
        matches!(
            self,
            Self::ExactLabel
                | Self::LabelPrefix
                | Self::WordPrefix
                | Self::TargetOrKeywordPrefix
        )
    }
}

/// A searchable and pinnable application or Control Panel entry in the Start Menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartCatalogEntry {
    pub id: String,
    pub label: String,
    pub launch_target: String,
    pub kind: StartCatalogKind,
    pub keywords: Vec<String>,
    pub submenu_path: Vec<String>,
    pub pinned_to_start: bool,
    pub pinned_to_taskbar: bool,
}

impl StartCatalogEntry {
    /// Creates an application entry.
    pub fn app(
        id: &str,
        label: &str,
        launch_target: &str,
        submenu_path: &[&str],
        pinned_to_start: bool,
        pinned_to_taskbar: bool,
    ) -> Self {
        Self {
            id: String::from(id),
            label: String::from(label),
            launch_target: String::from(launch_target),
            kind: StartCatalogKind::App,
            keywords: Vec::new(),
            submenu_path: submenu_path.iter().map(|s| String::from(*s)).collect(),
            pinned_to_start,
            pinned_to_taskbar,
        }
    }

    /// Creates a Control Panel (`.cpl`) entry.
    pub fn cpl(id: &str, label: &str, cpl_target: &str, keywords: &[&str]) -> Self {
        Self {
            id: String::from(id),
            label: String::from(label),
            launch_target: String::from(cpl_target),
            kind: StartCatalogKind::ControlPanel,
            keywords: keywords.iter().map(|s| String::from(*s)).collect(),
            submenu_path: Vec::new(),
            pinned_to_start: false,
            pinned_to_taskbar: false,
        }
    }

    /// Appends search keywords to this entry.
    pub fn with_keywords(mut self, keywords: &[&str]) -> Self {
        for kw in keywords {
            self.keywords.push(String::from(*kw));
        }
        self
    }
}

/// A single ranked search result row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuSearchResult {
    pub entry_index: usize,
    pub id: String,
    pub label: String,
    pub launch_target: String,
    pub kind: StartCatalogKind,
    pub rank: SearchMatchRank,
    pub highlighted: bool,
}

/// Launch event emitted when pressing Enter on the highlighted search result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartMenuLaunchEvent {
    pub id: String,
    pub label: String,
    pub launch_target: String,
    pub kind: StartCatalogKind,
}

/// Computes the [`SearchMatchRank`] for `entry` against a trimmed, lowercase `needle`.
pub fn rank_catalog_match(entry: &StartCatalogEntry, needle_lower: &str) -> Option<SearchMatchRank> {
    if needle_lower.is_empty() {
        return None;
    }
    let label_lower = entry.label.to_ascii_lowercase();
    if label_lower == needle_lower {
        return Some(SearchMatchRank::ExactLabel);
    }
    if label_lower.starts_with(needle_lower) {
        return Some(SearchMatchRank::LabelPrefix);
    }
    if label_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .skip(1)
        .any(|word| !word.is_empty() && word.starts_with(needle_lower))
    {
        return Some(SearchMatchRank::WordPrefix);
    }

    let target_lower = entry.launch_target.to_ascii_lowercase();
    let id_lower = entry.id.to_ascii_lowercase();
    if target_lower.starts_with(needle_lower)
        || id_lower.starts_with(needle_lower)
        || entry
            .keywords
            .iter()
            .any(|kw| kw.to_ascii_lowercase().starts_with(needle_lower))
    {
        return Some(SearchMatchRank::TargetOrKeywordPrefix);
    }

    if label_lower.contains(needle_lower) {
        return Some(SearchMatchRank::LabelSubstring);
    }
    if target_lower.contains(needle_lower)
        || id_lower.contains(needle_lower)
        || entry
            .keywords
            .iter()
            .any(|kw| kw.to_ascii_lowercase().contains(needle_lower))
    {
        return Some(SearchMatchRank::TargetOrKeywordSubstring);
    }

    None
}

/// Computes a ranked match tier for any `(id, label, launch_target)` tuple.
pub fn rank_item_fields(
    id: &str,
    label: &str,
    launch_target: &str,
    needle_lower: &str,
) -> Option<SearchMatchRank> {
    if needle_lower.is_empty() {
        return None;
    }
    let label_lower = label.to_ascii_lowercase();
    if label_lower == needle_lower {
        return Some(SearchMatchRank::ExactLabel);
    }
    if label_lower.starts_with(needle_lower) {
        return Some(SearchMatchRank::LabelPrefix);
    }
    if label_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .skip(1)
        .any(|word| !word.is_empty() && word.starts_with(needle_lower))
    {
        return Some(SearchMatchRank::WordPrefix);
    }
    let target_lower = launch_target.to_ascii_lowercase();
    let id_lower = id.to_ascii_lowercase();
    if target_lower.starts_with(needle_lower) || id_lower.starts_with(needle_lower) {
        return Some(SearchMatchRank::TargetOrKeywordPrefix);
    }
    if label_lower.contains(needle_lower) {
        return Some(SearchMatchRank::LabelSubstring);
    }
    if target_lower.contains(needle_lower) || id_lower.contains(needle_lower) {
        return Some(SearchMatchRank::TargetOrKeywordSubstring);
    }
    None
}

/// Builds the canonical Windows Start Menu catalog spanning inbox apps,
/// All Programs submenus (`Accessories`, `Games`, `System Tools`,
/// `Administrative Tools`), and Control Panel applets (`.cpl`).
pub fn default_start_catalog() -> Vec<StartCatalogEntry> {
    vec![
        // Pinned / top-level inbox apps
        StartCatalogEntry::app("ie", "Internet Explorer", "iexplore.exe", &[], true, true)
            .with_keywords(&["browser", "web"]),
        StartCatalogEntry::app(
            "explorer",
            "File Explorer",
            "explorer.exe",
            &["Accessories"],
            true,
            true,
        )
        .with_keywords(&["windows explorer", "files", "folders"]),
        // Accessories
        StartCatalogEntry::app(
            "notepad",
            "Notepad",
            "notepad.exe",
            &["Accessories"],
            true,
            false,
        )
        .with_keywords(&["text", "editor"]),
        StartCatalogEntry::app(
            "wordpad",
            "WordPad",
            "wordpad.exe",
            &["Accessories"],
            false,
            false,
        )
        .with_keywords(&["rtf", "document", "editor"]),
        StartCatalogEntry::app(
            "paint",
            "Paint",
            "mspaint.exe",
            &["Accessories"],
            false,
            false,
        )
        .with_keywords(&["draw", "image"]),
        StartCatalogEntry::app(
            "calc",
            "Calculator",
            "calc.exe",
            &["Accessories"],
            true,
            false,
        )
        .with_keywords(&["math"]),
        StartCatalogEntry::app(
            "cmd",
            "Command Prompt",
            "cmd.exe",
            &["Accessories"],
            false,
            false,
        )
        .with_keywords(&["terminal", "console", "shell"]),
        StartCatalogEntry::app(
            "powershell",
            "Windows PowerShell",
            "powershell.exe",
            &["Accessories"],
            false,
            false,
        )
        .with_keywords(&["ps", "shell", "terminal", "console"]),
        StartCatalogEntry::app(
            "edge",
            "Microsoft Edge",
            "msedge.exe",
            &[],
            true,
            true,
        )
        .with_keywords(&["edge", "browser", "web", "internet"]),
        StartCatalogEntry::app(
            "control",
            "Control Panel",
            "control.exe",
            &[],
            false,
            false,
        )
        .with_keywords(&["control", "system", "applet"]),
        StartCatalogEntry::app(
            "settings",
            "Settings",
            "ms-settings:",
            &[],
            true,
            false,
        )
        .with_keywords(&["windows settings", "display", "personalization", "system"]),
        StartCatalogEntry::app(
            "regedit",
            "Registry Editor",
            "regedit.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        )
        .with_keywords(&["registry", "reg"]),
        StartCatalogEntry::app(
            "taskmgr",
            "Task Manager",
            "taskmgr.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        )
        .with_keywords(&["processes", "performance", "cpu"]),
        StartCatalogEntry::app(
            "snip",
            "Snipping Tool",
            "SnippingTool.exe",
            &["Accessories"],
            false,
            false,
        )
        .with_keywords(&["screenshot"]),
        // Accessories -> System Tools
        StartCatalogEntry::app(
            "cleanmgr",
            "Disk Cleanup",
            "cleanmgr.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "dfrgui",
            "Disk Defragmenter",
            "dfrgui.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "msinfo32",
            "System Information",
            "msinfo32.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "rstrui",
            "System Restore",
            "rstrui.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "charmap",
            "Character Map",
            "charmap.exe",
            &["Accessories", "System Tools"],
            false,
            false,
        ),
        // Games
        StartCatalogEntry::app("sol", "Solitaire", "sol.exe", &["Games"], false, false),
        StartCatalogEntry::app(
            "winmine",
            "Minesweeper",
            "winmine.exe",
            &["Games"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "freecell",
            "FreeCell",
            "freecell.exe",
            &["Games"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "spider",
            "Spider Solitaire",
            "spider.exe",
            &["Games"],
            false,
            false,
        ),
        StartCatalogEntry::app("hearts", "Hearts", "mshearts.exe", &["Games"], false, false),
        // Administrative Tools
        StartCatalogEntry::app(
            "compmgmt",
            "Computer Management",
            "compmgmt.msc",
            &["Administrative Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "eventvwr",
            "Event Viewer",
            "eventvwr.msc",
            &["Administrative Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "services",
            "Services",
            "services.msc",
            &["Administrative Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "secpol",
            "Local Security Policy",
            "secpol.msc",
            &["Administrative Tools"],
            false,
            false,
        ),
        StartCatalogEntry::app(
            "perfmon",
            "Performance Monitor",
            "perfmon.msc",
            &["Administrative Tools"],
            false,
            false,
        ),
        // Control Panel applets (.cpl)
        StartCatalogEntry::cpl(
            "desk.cpl",
            "Display",
            "desk.cpl",
            &["screen", "resolution", "wallpaper", "monitor", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "ncpa.cpl",
            "Network Connections",
            "ncpa.cpl",
            &["ethernet", "wifi", "adapter", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "sysdm.cpl",
            "System Properties",
            "sysdm.cpl",
            &["environment", "computer name", "system", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "appwiz.cpl",
            "Programs and Features",
            "appwiz.cpl",
            &["uninstall", "add remove", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "mmsys.cpl",
            "Sound",
            "mmsys.cpl",
            &["audio", "volume", "speakers", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "powercfg.cpl",
            "Power Options",
            "powercfg.cpl",
            &["battery", "sleep", "plan", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "timedate.cpl",
            "Date and Time",
            "timedate.cpl",
            &["clock", "timezone", "calendar", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "main.cpl",
            "Mouse",
            "main.cpl",
            &["pointer", "cursor", "control panel"],
        ),
        StartCatalogEntry::cpl(
            "nusrmgr.cpl",
            "User Accounts",
            "nusrmgr.cpl",
            &["profile", "password", "darcy reed", "control panel"],
        ),
    ]
}

/// Cross-era live Start Menu search, Pin/Unpin, and launch controller.
#[derive(Debug, Clone)]
pub struct StartMenuSearchController {
    era: StartSearchEra,
    query: String,
    entries: Vec<StartCatalogEntry>,
    results: Vec<StartMenuSearchResult>,
    selected_index: Option<usize>,
    last_launched: Option<StartMenuLaunchEvent>,
}

impl StartMenuSearchController {
    /// Creates a controller for `era` preloaded with [`default_start_catalog`].
    pub fn new(era: StartSearchEra) -> Self {
        Self::with_entries(era, default_start_catalog())
    }

    /// Creates a controller for `era` with a custom catalog.
    pub fn with_entries(era: StartSearchEra, entries: Vec<StartCatalogEntry>) -> Self {
        Self {
            era,
            query: String::new(),
            entries,
            results: Vec::new(),
            selected_index: None,
            last_launched: None,
        }
    }

    pub const fn era(&self) -> StartSearchEra {
        self.era
    }

    pub fn set_era(&mut self, era: StartSearchEra) {
        self.era = era;
    }

    pub fn query(&self) -> &str {
        &self.query
    }

    pub fn entries(&self) -> &[StartCatalogEntry] {
        &self.entries
    }

    pub fn results(&self) -> &[StartMenuSearchResult] {
        &self.results
    }

    pub const fn selected_index(&self) -> Option<usize> {
        self.selected_index
    }

    pub fn selected_result(&self) -> Option<&StartMenuSearchResult> {
        self.selected_index.and_then(|i| self.results.get(i))
    }

    pub fn last_launched(&self) -> Option<&StartMenuLaunchEvent> {
        self.last_launched.as_ref()
    }

    /// Sets the live search query, ranks matches (prefix ahead of substring),
    /// and highlights the top match (index 0) when results are non-empty.
    pub fn set_query(&mut self, query: &str) {
        self.query.clear();
        self.query.push_str(query);
        self.recompute_results();
    }

    /// Appends a typed character to the live search query and updates rankings.
    pub fn push_char(&mut self, ch: char) {
        self.query.push(ch);
        self.recompute_results();
    }

    /// Removes the last character from the live search query and updates rankings.
    pub fn backspace(&mut self) {
        self.query.pop();
        self.recompute_results();
    }

    /// Clears the live search query and resets selection.
    pub fn clear_query(&mut self) {
        self.query.clear();
        self.results.clear();
        self.selected_index = None;
    }

    fn recompute_results(&mut self) {
        self.results.clear();
        let needle = self.query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            self.selected_index = None;
            return;
        }

        let mut ranked: Vec<(SearchMatchRank, usize)> = Vec::new();
        for (idx, entry) in self.entries.iter().enumerate() {
            if let Some(rank) = rank_catalog_match(entry, &needle) {
                ranked.push((rank, idx));
            }
        }

        ranked.sort_by(|(ra, ia), (rb, ib)| {
            ra.cmp(rb).then_with(|| {
                self.entries[*ia]
                    .label
                    .to_ascii_lowercase()
                    .cmp(&self.entries[*ib].label.to_ascii_lowercase())
            })
        });

        for (pos, (rank, entry_index)) in ranked.into_iter().enumerate() {
            let entry = &self.entries[entry_index];
            self.results.push(StartMenuSearchResult {
                entry_index,
                id: entry.id.clone(),
                label: entry.label.clone(),
                launch_target: entry.launch_target.clone(),
                kind: entry.kind,
                rank,
                highlighted: pos == 0,
            });
        }

        self.selected_index = if self.results.is_empty() {
            None
        } else {
            Some(0)
        };
    }

    fn sync_highlight_flags(&mut self) {
        for (i, item) in self.results.iter_mut().enumerate() {
            item.highlighted = self.selected_index == Some(i);
        }
    }

    /// Moves keyboard selection down by one row (Down arrow), wrapping cleanly.
    pub fn select_next(&mut self) -> Option<usize> {
        let len = self.results.len();
        if len == 0 {
            self.selected_index = None;
            return None;
        }
        let next = match self.selected_index {
            Some(i) => (i + 1) % len,
            None => 0,
        };
        self.selected_index = Some(next);
        self.sync_highlight_flags();
        self.selected_index
    }

    /// Moves keyboard selection up by one row (Up arrow), wrapping cleanly.
    pub fn select_prev(&mut self) -> Option<usize> {
        let len = self.results.len();
        if len == 0 {
            self.selected_index = None;
            return None;
        }
        let prev = match self.selected_index {
            Some(0) | None => len - 1,
            Some(i) => i - 1,
        };
        self.selected_index = Some(prev);
        self.sync_highlight_flags();
        self.selected_index
    }

    /// Launches the currently highlighted search result (Enter key).
    pub fn launch_selected(&mut self) -> Option<StartMenuLaunchEvent> {
        let selected = self.selected_result()?;
        let event = StartMenuLaunchEvent {
            id: selected.id.clone(),
            label: selected.label.clone(),
            launch_target: selected.launch_target.clone(),
            kind: selected.kind,
        };
        self.last_launched = Some(event.clone());
        Some(event)
    }

    /// Selects a specific search result row by index (for mouse hover or click).
    pub fn select_index(&mut self, idx: usize) -> bool {
        if idx >= self.results.len() {
            return false;
        }
        self.selected_index = Some(idx);
        self.sync_highlight_flags();
        true
    }

    /// Handles Win32 virtual key presses (`VK_UP`, `VK_DOWN`, `VK_RETURN`, `VK_BACK`, `VK_ESCAPE`)
    /// inside the Start Menu search box. Returns `Some(event)` when Enter launches the highlighted app.
    pub fn handle_key_down(&mut self, vk: u16) -> Option<StartMenuLaunchEvent> {
        const VK_BACK: u16 = 0x08;
        const VK_RETURN: u16 = 0x0D;
        const VK_ESCAPE: u16 = 0x1B;
        const VK_UP: u16 = 0x26;
        const VK_DOWN: u16 = 0x28;

        match vk {
            VK_DOWN => {
                self.select_next();
                None
            }
            VK_UP => {
                self.select_prev();
                None
            }
            VK_RETURN => self.launch_selected(),
            VK_BACK => {
                self.backspace();
                None
            }
            VK_ESCAPE => {
                self.clear_query();
                None
            }
            _ => None,
        }
    }

    /// Toggles Pin/Unpin to Start for the entry matching `id`. Returns the new pinned state.
    pub fn toggle_pin_to_start(&mut self, id: &str) -> Option<bool> {
        let entry = self
            .entries
            .iter_mut()
            .find(|e| e.id.eq_ignore_ascii_case(id))?;
        entry.pinned_to_start = !entry.pinned_to_start;
        Some(entry.pinned_to_start)
    }

    /// Toggles Pin/Unpin to Taskbar for the entry matching `id`. Returns the new pinned state.
    pub fn toggle_pin_to_taskbar(&mut self, id: &str) -> Option<bool> {
        let entry = self
            .entries
            .iter_mut()
            .find(|e| e.id.eq_ignore_ascii_case(id))?;
        entry.pinned_to_taskbar = !entry.pinned_to_taskbar;
        Some(entry.pinned_to_taskbar)
    }

    /// Returns all entries currently pinned to the Start Menu.
    pub fn pinned_start_entries(&self) -> Vec<&StartCatalogEntry> {
        self.entries.iter().filter(|e| e.pinned_to_start).collect()
    }

    /// Returns all entries currently pinned to the Taskbar.
    pub fn pinned_taskbar_entries(&self) -> Vec<&StartCatalogEntry> {
        self.entries.iter().filter(|e| e.pinned_to_taskbar).collect()
    }
}

/// Entry inside a cascading All Programs submenu flyout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmenuItem {
    /// Cascading folder with a Marlett `0x34` triangle.
    Folder { name: String },
    /// Launchable program inside the folder.
    Program {
        id: String,
        label: String,
        launch_target: String,
    },
}

/// Cascading All Programs folder node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllProgramsFolder {
    pub name: String,
    pub subfolders: Vec<AllProgramsFolder>,
    pub programs: Vec<(String, String, String)>,
}

impl AllProgramsFolder {
    /// Creates a new folder node.
    pub fn new(
        name: &str,
        subfolders: Vec<AllProgramsFolder>,
        programs: &[(&str, &str, &str)],
    ) -> Self {
        Self {
            name: String::from(name),
            subfolders,
            programs: programs
                .iter()
                .map(|(id, label, target)| {
                    (String::from(*id), String::from(*label), String::from(*target))
                })
                .collect(),
        }
    }

    /// Lists child items in Windows All Programs order (subfolders first, then programs).
    pub fn items(&self) -> Vec<SubmenuItem> {
        let mut out = Vec::with_capacity(self.subfolders.len() + self.programs.len());
        for sub in &self.subfolders {
            out.push(SubmenuItem::Folder {
                name: sub.name.clone(),
            });
        }
        for (id, label, target) in &self.programs {
            out.push(SubmenuItem::Program {
                id: id.clone(),
                label: label.clone(),
                launch_target: target.clone(),
            });
        }
        out
    }
}

/// Builds the canonical All Programs cascading submenu tree with `Accessories`,
/// `Games`, `System Tools` (both nested under `Accessories` and directly reachable),
/// and `Administrative Tools`.
pub fn default_all_programs_tree() -> Vec<AllProgramsFolder> {
    let system_tools_programs: &[(&str, &str, &str)] = &[
        ("cleanmgr", "Disk Cleanup", "cleanmgr.exe"),
        ("dfrgui", "Disk Defragmenter", "dfrgui.exe"),
        ("msinfo32", "System Information", "msinfo32.exe"),
        ("rstrui", "System Restore", "rstrui.exe"),
        ("charmap", "Character Map", "charmap.exe"),
    ];

    let nested_system_tools = AllProgramsFolder::new("System Tools", Vec::new(), system_tools_programs);
    let top_system_tools = AllProgramsFolder::new("System Tools", Vec::new(), system_tools_programs);

    let accessories = AllProgramsFolder::new(
        "Accessories",
        vec![nested_system_tools],
        &[
            ("calc", "Calculator", "calc.exe"),
            ("cmd", "Command Prompt", "cmd.exe"),
            ("notepad", "Notepad", "notepad.exe"),
            ("paint", "Paint", "mspaint.exe"),
            ("snip", "Snipping Tool", "SnippingTool.exe"),
            ("wordpad", "WordPad", "wordpad.exe"),
        ],
    );

    let games = AllProgramsFolder::new(
        "Games",
        Vec::new(),
        &[
            ("freecell", "FreeCell", "freecell.exe"),
            ("hearts", "Hearts", "mshearts.exe"),
            ("winmine", "Minesweeper", "winmine.exe"),
            ("sol", "Solitaire", "sol.exe"),
            ("spider", "Spider Solitaire", "spider.exe"),
        ],
    );

    let admin_tools = AllProgramsFolder::new(
        "Administrative Tools",
        Vec::new(),
        &[
            ("compmgmt", "Computer Management", "compmgmt.msc"),
            ("eventvwr", "Event Viewer", "eventvwr.msc"),
            ("perfmon", "Performance Monitor", "perfmon.msc"),
            ("secpol", "Local Security Policy", "secpol.msc"),
            ("services", "Services", "services.msc"),
        ],
    );

    vec![accessories, games, top_system_tools, admin_tools]
}

/// Stateful cascading All Programs submenu navigator.
#[derive(Debug, Clone)]
pub struct AllProgramsNavigator {
    roots: Vec<AllProgramsFolder>,
    open_path: Vec<String>,
}

impl Default for AllProgramsNavigator {
    fn default() -> Self {
        Self::new()
    }
}

impl AllProgramsNavigator {
    /// Creates a navigator preloaded with [`default_all_programs_tree`].
    pub fn new() -> Self {
        Self {
            roots: default_all_programs_tree(),
            open_path: Vec::new(),
        }
    }

    /// Returns the stack of currently open cascading submenu folder names.
    pub fn open_path(&self) -> &[String] {
        &self.open_path
    }

    /// Returns the top-level All Programs folders.
    pub fn root_folders(&self) -> &[AllProgramsFolder] {
        &self.roots
    }

    fn resolve_folder(&self, path: &[String]) -> Option<&AllProgramsFolder> {
        let first = path.first()?;
        let mut current = self
            .roots
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(first))?;
        for seg in path.iter().skip(1) {
            current = current
                .subfolders
                .iter()
                .find(|f| f.name.eq_ignore_ascii_case(seg))?;
        }
        Some(current)
    }

    /// Opens a child cascading submenu folder from the current cascade level
    /// (or replaces the top level when `folder_name` is a root folder while at depth 1).
    pub fn open_submenu(&mut self, folder_name: &str) -> bool {
        if self.open_path.is_empty() {
            if let Some(root) = self
                .roots
                .iter()
                .find(|f| f.name.eq_ignore_ascii_case(folder_name))
            {
                self.open_path.push(root.name.clone());
                return true;
            }
            return false;
        }

        if let Some(active) = self.resolve_folder(&self.open_path) {
            if let Some(child) = active
                .subfolders
                .iter()
                .find(|f| f.name.eq_ignore_ascii_case(folder_name))
            {
                let name = child.name.clone();
                self.open_path.push(name);
                return true;
            }
        }

        // Switching to a sibling root folder from an already-open submenu.
        if let Some(root) = self
            .roots
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(folder_name))
        {
            self.open_path.clear();
            self.open_path.push(root.name.clone());
            return true;
        }

        false
    }

    /// Closes the innermost open cascading submenu (Left arrow / Escape).
    pub fn close_top_submenu(&mut self) -> Option<String> {
        self.open_path.pop()
    }

    /// Closes all open cascading submenus.
    pub fn close_all(&mut self) {
        self.open_path.clear();
    }

    /// Returns the items visible in the active cascade level (or root folders if none open).
    pub fn current_items(&self) -> Vec<SubmenuItem> {
        if let Some(folder) = self.resolve_folder(&self.open_path) {
            folder.items()
        } else {
            self.roots
                .iter()
                .map(|f| SubmenuItem::Folder {
                    name: f.name.clone(),
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_search_ranks_prefix_ahead_of_substring_across_apps_and_cpls_all_eras() {
        for era in StartSearchEra::ALL {
            let mut ctrl = StartMenuSearchController::new(era);
            assert!(!era.placeholder().is_empty());

            // "pad" matches WordPad (substring) and Notepad (substring), whereas
            // "note" prefix-matches Notepad and "sys" prefix-matches System Information,
            // System Properties (sysdm.cpl), System Restore ahead of substring hits like mmsys.cpl.
            ctrl.set_query("sys");
            let results = ctrl.results();
            assert!(
                results.len() >= 4,
                "{era:?}: expected apps + CPL matches for 'sys', got {}",
                results.len()
            );

            // Top match is highlighted automatically.
            assert_eq!(ctrl.selected_index(), Some(0));
            assert!(results[0].highlighted);
            assert!(results.iter().skip(1).all(|r| !r.highlighted));

            // Both apps and CPLs appear in results.
            assert!(
                results.iter().any(|r| r.kind == StartCatalogKind::App),
                "{era:?}: expected App match in 'sys' search"
            );
            assert!(
                results
                    .iter()
                    .any(|r| r.kind == StartCatalogKind::ControlPanel && r.id == "sysdm.cpl"),
                "{era:?}: expected sysdm.cpl match in 'sys' search"
            );
            assert!(
                results
                    .iter()
                    .any(|r| r.kind == StartCatalogKind::ControlPanel && r.id == "mmsys.cpl"),
                "{era:?}: expected mmsys.cpl substring match in 'sys' search"
            );

            // Every prefix match strictly precedes every substring match.
            let mut seen_substring = false;
            for res in results {
                if !res.rank.is_prefix() {
                    seen_substring = true;
                } else {
                    assert!(
                        !seen_substring,
                        "{era:?}: prefix match {:?} appeared after substring match",
                        res.label
                    );
                }
            }
        }
    }

    #[test]
    fn live_search_up_down_selection_and_enter_launch() {
        let mut ctrl = StartMenuSearchController::new(StartSearchEra::Win11);
        ctrl.set_query("p");
        let count = ctrl.results().len();
        assert!(count >= 3, "expected multiple 'p' matches, got {count}");
        assert_eq!(ctrl.selected_index(), Some(0));

        let first_id = ctrl.results()[0].id.clone();
        let second_id = ctrl.results()[1].id.clone();
        let last_id = ctrl.results()[count - 1].id.clone();

        // Down moves highlight to index 1.
        assert_eq!(ctrl.select_next(), Some(1));
        assert!(!ctrl.results()[0].highlighted);
        assert!(ctrl.results()[1].highlighted);
        assert_eq!(
            ctrl.selected_result().map(|r| r.id.as_str()),
            Some(second_id.as_str())
        );

        // Up returns to index 0, then wraps to last item.
        assert_eq!(ctrl.select_prev(), Some(0));
        assert_eq!(
            ctrl.selected_result().map(|r| r.id.as_str()),
            Some(first_id.as_str())
        );
        assert_eq!(ctrl.select_prev(), Some(count - 1));
        assert_eq!(
            ctrl.selected_result().map(|r| r.id.as_str()),
            Some(last_id.as_str())
        );

        // Enter launches the currently selected item.
        let launched = ctrl.launch_selected().expect("Enter launches selected item");
        assert_eq!(launched.id, last_id);
        assert_eq!(ctrl.last_launched(), Some(&launched));

        // Typing / backspace updates live results and resets highlight to top match.
        ctrl.clear_query();
        assert!(ctrl.results().is_empty());
        assert_eq!(ctrl.selected_index(), None);
        for ch in "desk.cpl".chars() {
            ctrl.push_char(ch);
        }
        assert_eq!(ctrl.selected_index(), Some(0));
        let cpl_launch = ctrl.launch_selected().expect("launch desk.cpl");
        assert_eq!(cpl_launch.id, "desk.cpl");
        assert_eq!(cpl_launch.kind, StartCatalogKind::ControlPanel);
    }

    #[test]
    fn pin_and_unpin_start_and_taskbar_state_toggles() {
        let mut ctrl = StartMenuSearchController::new(StartSearchEra::Win10);

        // Paint starts unpinned on both Start and Taskbar.
        assert!(!ctrl.pinned_start_entries().iter().any(|e| e.id == "paint"));
        assert!(!ctrl.pinned_taskbar_entries().iter().any(|e| e.id == "paint"));

        // Pin Paint to Start and Taskbar.
        assert_eq!(ctrl.toggle_pin_to_start("paint"), Some(true));
        assert_eq!(ctrl.toggle_pin_to_taskbar("paint"), Some(true));
        assert!(ctrl.pinned_start_entries().iter().any(|e| e.id == "paint"));
        assert!(ctrl.pinned_taskbar_entries().iter().any(|e| e.id == "paint"));

        // Unpin Paint from Start and Taskbar.
        assert_eq!(ctrl.toggle_pin_to_start("paint"), Some(false));
        assert_eq!(ctrl.toggle_pin_to_taskbar("paint"), Some(false));
        assert!(!ctrl.pinned_start_entries().iter().any(|e| e.id == "paint"));
        assert!(!ctrl.pinned_taskbar_entries().iter().any(|e| e.id == "paint"));

        // Unknown id returns None.
        assert_eq!(ctrl.toggle_pin_to_start("nonexistent"), None);
        assert_eq!(ctrl.toggle_pin_to_taskbar("nonexistent"), None);
    }

    #[test]
    fn all_programs_cascading_submenu_navigation_covers_canonical_folders() {
        let mut nav = AllProgramsNavigator::new();
        assert!(nav.open_path().is_empty());

        let roots: Vec<String> = nav
            .root_folders()
            .iter()
            .map(|f| f.name.clone())
            .collect();
        assert_eq!(
            roots,
            vec![
                "Accessories",
                "Games",
                "System Tools",
                "Administrative Tools"
            ]
        );

        // Cascade Accessories -> System Tools.
        assert!(nav.open_submenu("Accessories"));
        assert_eq!(nav.open_path(), &["Accessories"]);
        let acc_items = nav.current_items();
        assert!(acc_items.iter().any(|i| matches!(
            i,
            SubmenuItem::Folder { name } if name == "System Tools"
        )));
        assert!(acc_items.iter().any(|i| matches!(
            i,
            SubmenuItem::Program { id, .. } if id == "notepad"
        )));

        assert!(nav.open_submenu("System Tools"));
        assert_eq!(nav.open_path(), &["Accessories", "System Tools"]);
        let sys_items = nav.current_items();
        assert!(sys_items.iter().any(|i| matches!(
            i,
            SubmenuItem::Program { id, .. } if id == "cleanmgr"
        )));

        // Pop back to Accessories.
        assert_eq!(nav.close_top_submenu().as_deref(), Some("System Tools"));
        assert_eq!(nav.open_path(), &["Accessories"]);

        // Switch to Games and Administrative Tools.
        assert!(nav.open_submenu("Games"));
        assert_eq!(nav.open_path(), &["Games"]);
        assert!(nav.current_items().iter().any(|i| matches!(
            i,
            SubmenuItem::Program { id, .. } if id == "sol"
        )));

        assert!(nav.open_submenu("Administrative Tools"));
        assert_eq!(nav.open_path(), &["Administrative Tools"]);
        assert!(nav.current_items().iter().any(|i| matches!(
            i,
            SubmenuItem::Program { id, .. } if id == "eventvwr"
        )));

        nav.close_all();
        assert!(nav.open_path().is_empty());
    }

    #[test]
    fn start_search_filters_all_core_windows_apps_and_keyboard_launches() {
        let expected_queries = [
            ("cmd", "cmd.exe"),
            ("powershell", "powershell.exe"),
            ("notepad", "notepad.exe"),
            ("calc", "calc.exe"),
            ("paint", "mspaint.exe"),
            ("explorer", "explorer.exe"),
            ("control", "control.exe"),
            ("regedit", "regedit.exe"),
            ("taskmgr", "taskmgr.exe"),
            ("edge", "msedge.exe"),
            ("settings", "ms-settings:"),
        ];

        for era in StartSearchEra::ALL {
            let mut ctrl = StartMenuSearchController::new(era);
            for (query, expected_target) in expected_queries {
                ctrl.set_query(query);
                assert!(
                    !ctrl.results().is_empty(),
                    "{era:?}: query '{query}' must return at least one result"
                );
                let top = ctrl.selected_result().expect("top result highlighted");
                assert_eq!(
                    top.launch_target, expected_target,
                    "{era:?}: query '{query}' expected top target '{expected_target}', got '{}'",
                    top.launch_target
                );
                // Pressing Enter via handle_key_down launches the top match.
                let launched = ctrl
                    .handle_key_down(0x0D)
                    .expect("Enter key must return launch event");
                assert_eq!(launched.launch_target, expected_target);
            }

            // Arrow-key movement + Escape clear.
            ctrl.set_query("p");
            assert!(ctrl.results().len() >= 3);
            assert_eq!(ctrl.selected_index(), Some(0));
            assert!(ctrl.handle_key_down(0x28).is_none()); // VK_DOWN
            assert_eq!(ctrl.selected_index(), Some(1));
            assert!(ctrl.handle_key_down(0x26).is_none()); // VK_UP
            assert_eq!(ctrl.selected_index(), Some(0));
            assert!(ctrl.handle_key_down(0x1B).is_none()); // VK_ESCAPE
            assert!(ctrl.results().is_empty());
        }
    }
}
