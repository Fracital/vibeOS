//! Taskbar Jump Lists (`JumpListMenu`) and classic taskbar context menu fallback.

use super::{Rect, WindowsEdition};

/// Authentic Windows Jump List category kind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JumpListCategoryKind {
    Pinned,
    Frequent,
    Recent,
    Tasks,
    Custom(String),
}

impl JumpListCategoryKind {
    pub fn default_title(&self) -> &str {
        match self {
            Self::Pinned => "Pinned",
            Self::Frequent => "Frequent",
            Self::Recent => "Recent",
            Self::Tasks => "Tasks",
            Self::Custom(name) => name.as_str(),
        }
    }
}

/// Single destination or task entry inside a Jump List category.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListItem {
    pub id: String,
    pub title: String,
    pub description: String,
    pub icon_id: u32,
    pub command: String,
    pub arguments: String,
    pub requires_elevation: bool,
    pub pinned: bool,
}

impl JumpListItem {
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        command: impl Into<String>,
        arguments: impl Into<String>,
    ) -> Self {
        let title_str = title.into();
        Self {
            id: id.into(),
            description: title_str.clone(),
            title: title_str,
            icon_id: 0,
            command: command.into(),
            arguments: arguments.into(),
            requires_elevation: false,
            pinned: false,
        }
    }

    pub fn with_elevation(mut self, requires_elevation: bool) -> Self {
        self.requires_elevation = requires_elevation;
        self
    }

    pub fn with_icon(mut self, icon_id: u32) -> Self {
        self.icon_id = icon_id;
        self
    }
}

/// A named category inside a Jump List.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JumpListCategory {
    pub kind: JumpListCategoryKind,
    pub title: String,
    pub items: Vec<JumpListItem>,
}

impl JumpListCategory {
    pub fn new(kind: JumpListCategoryKind, items: Vec<JumpListItem>) -> Self {
        let title = kind.default_title().to_string();
        Self { kind, title, items }
    }
}

/// Footer / system action at the bottom of a Jump List or classic context menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JumpListFooterAction {
    LaunchApp,
    PinToTaskbar,
    UnpinFromTaskbar,
    CloseWindow,
    CloseAllWindows,
    // Classic Win95..Vista system menu entries
    Restore,
    Minimize,
    Maximize,
}

impl JumpListFooterAction {
    pub fn label(&self, app_name: &str) -> String {
        match self {
            Self::LaunchApp => app_name.to_string(),
            Self::PinToTaskbar => "Pin to taskbar".to_string(),
            Self::UnpinFromTaskbar => "Unpin from taskbar".to_string(),
            Self::CloseWindow => "Close window".to_string(),
            Self::CloseAllWindows => "Close all windows".to_string(),
            Self::Restore => "Restore".to_string(),
            Self::Minimize => "Minimize".to_string(),
            Self::Maximize => "Maximize".to_string(),
        }
    }
}

/// Action returned when the user activates an entry in the Jump List.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JumpListOutcome {
    ExecuteItem {
        app_id: String,
        item_id: String,
        command: String,
        arguments: String,
        requires_elevation: bool,
    },
    LaunchApp(String),
    ToggleTaskbarPin {
        app_id: String,
        pinned: bool,
    },
    CloseWindow(String),
    CloseAllWindows(String),
    ClassicWindowAction {
        app_id: String,
        action: JumpListFooterAction,
    },
}

/// Complete Jump List definition for one taskbar application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppJumpList {
    pub app_id: String,
    pub app_name: String,
    pub icon_id: u32,
    pub pinned_to_taskbar: bool,
    pub open_window_count: usize,
    pub categories: Vec<JumpListCategory>,
}

impl AppJumpList {
    pub fn new(app_id: impl Into<String>, app_name: impl Into<String>, icon_id: u32) -> Self {
        Self {
            app_id: app_id.into(),
            app_name: app_name.into(),
            icon_id,
            pinned_to_taskbar: false,
            open_window_count: 0,
            categories: Vec::new(),
        }
    }

    /// Authentic File Explorer Jump List with Frequent folders and Tasks.
    pub fn explorer_default() -> Self {
        let mut jl = Self::new("explorer.exe", "File Explorer", 101);
        jl.pinned_to_taskbar = true;
        jl.open_window_count = 1;
        jl.categories = vec![
            JumpListCategory::new(
                JumpListCategoryKind::Frequent,
                vec![
                    JumpListItem::new("freq_desktop", "Desktop", "explorer.exe", "C:\\Users\\vida\\Desktop"),
                    JumpListItem::new("freq_downloads", "Downloads", "explorer.exe", "C:\\Users\\vida\\Downloads"),
                    JumpListItem::new("freq_documents", "Documents", "explorer.exe", "C:\\Users\\vida\\Documents"),
                ],
            ),
            JumpListCategory::new(
                JumpListCategoryKind::Tasks,
                vec![JumpListItem::new("task_new_win", "New window", "explorer.exe", "")],
            ),
        ];
        jl
    }

    /// Authentic Command Prompt Jump List with Administrator elevation task.
    pub fn cmd_default() -> Self {
        let mut jl = Self::new("cmd.exe", "Command Prompt", 102);
        jl.open_window_count = 1;
        jl.categories = vec![
            JumpListCategory::new(
                JumpListCategoryKind::Recent,
                vec![JumpListItem::new("rec_src", "C:\\src\\vibeos", "cmd.exe", "/K cd C:\\src\\vibeos")],
            ),
            JumpListCategory::new(
                JumpListCategoryKind::Tasks,
                vec![
                    JumpListItem::new("task_new_cmd", "New window", "cmd.exe", ""),
                    JumpListItem::new(
                        "task_admin_cmd",
                        "Open Command Prompt as Administrator",
                        "cmd.exe",
                        "",
                    )
                    .with_elevation(true),
                ],
            ),
        ];
        jl
    }

    /// Authentic Browser Jump List with New window and InPrivate window tasks.
    pub fn browser_default() -> Self {
        let mut jl = Self::new("msedge.exe", "Web Browser", 103);
        jl.pinned_to_taskbar = true;
        jl.open_window_count = 2;
        jl.categories = vec![
            JumpListCategory::new(
                JumpListCategoryKind::Recent,
                vec![
                    JumpListItem::new("rec_home", "vibeOS Start Page", "msedge.exe", "https://vibeos.local"),
                    JumpListItem::new("rec_docs", "Win32 API Reference", "msedge.exe", "https://docs.local/win32"),
                ],
            ),
            JumpListCategory::new(
                JumpListCategoryKind::Tasks,
                vec![
                    JumpListItem::new("task_new_window", "New window", "msedge.exe", "--new-window"),
                    JumpListItem::new("task_inprivate", "InPrivate window", "msedge.exe", "--inprivate"),
                ],
            ),
        ];
        jl
    }

    /// Pins a Recent or Frequent item into the `Pinned` category.
    pub fn pin_item(&mut self, item_id: &str) -> bool {
        let mut found: Option<JumpListItem> = None;
        for cat in &mut self.categories {
            if matches!(cat.kind, JumpListCategoryKind::Recent | JumpListCategoryKind::Frequent) {
                if let Some(pos) = cat.items.iter().position(|i| i.id == item_id) {
                    let mut item = cat.items.remove(pos);
                    item.pinned = true;
                    found = Some(item);
                    break;
                }
            }
        }
        if let Some(item) = found {
            if let Some(pinned_cat) = self
                .categories
                .iter_mut()
                .find(|c| c.kind == JumpListCategoryKind::Pinned)
            {
                pinned_cat.items.push(item);
            } else {
                self.categories
                    .insert(0, JumpListCategory::new(JumpListCategoryKind::Pinned, vec![item]));
            }
            true
        } else {
            false
        }
    }

    /// Removes an item from any non-Tasks category (`Remove from this list`).
    pub fn remove_item(&mut self, item_id: &str) -> bool {
        let mut removed = false;
        for cat in &mut self.categories {
            if cat.kind != JumpListCategoryKind::Tasks {
                let before = cat.items.len();
                cat.items.retain(|i| i.id != item_id);
                if cat.items.len() != before {
                    removed = true;
                }
            }
        }
        self.categories.retain(|c| !c.items.is_empty());
        removed
    }

    /// Computes footer actions based on edition, pin state, and open window count.
    pub fn footer_actions(&self, edition: WindowsEdition) -> Vec<JumpListFooterAction> {
        if !edition.supports_jump_lists() {
            // Classic Win95..Vista right-click system menu on taskbar button.
            return vec![
                JumpListFooterAction::Restore,
                JumpListFooterAction::Minimize,
                JumpListFooterAction::Maximize,
                if self.open_window_count > 1 {
                    JumpListFooterAction::CloseAllWindows
                } else {
                    JumpListFooterAction::CloseWindow
                },
            ];
        }

        let mut actions = Vec::new();
        actions.push(JumpListFooterAction::LaunchApp);
        if self.pinned_to_taskbar {
            actions.push(JumpListFooterAction::UnpinFromTaskbar);
        } else {
            actions.push(JumpListFooterAction::PinToTaskbar);
        }
        if self.open_window_count == 1 {
            actions.push(JumpListFooterAction::CloseWindow);
        } else if self.open_window_count > 1 {
            actions.push(JumpListFooterAction::CloseAllWindows);
        }
        actions
    }
}

/// Right-click taskbar Jump List menu controller.
#[derive(Debug, Clone)]
pub struct JumpListMenu {
    pub edition: WindowsEdition,
    pub open_app_id: Option<String>,
    pub anchor_rect: Rect,
    pub lists: Vec<AppJumpList>,
}

impl JumpListMenu {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            open_app_id: None,
            anchor_rect: Rect::default(),
            lists: vec![
                AppJumpList::explorer_default(),
                AppJumpList::cmd_default(),
                AppJumpList::browser_default(),
            ],
        }
    }

    pub fn register_app(&mut self, list: AppJumpList) {
        if let Some(existing) = self.lists.iter_mut().find(|l| l.app_id == list.app_id) {
            *existing = list;
        } else {
            self.lists.push(list);
        }
    }

    pub fn get(&self, app_id: &str) -> Option<&AppJumpList> {
        self.lists.iter().find(|l| l.app_id == app_id)
    }

    pub fn get_mut(&mut self, app_id: &str) -> Option<&mut AppJumpList> {
        self.lists.iter_mut().find(|l| l.app_id == app_id)
    }

    /// Opens the Jump List (or classic system menu on Win95..Vista) anchored to a taskbar button.
    pub fn open_for_app(&mut self, app_id: &str, button_rect: Rect) -> bool {
        if self.get(app_id).is_some() {
            self.open_app_id = Some(app_id.to_string());
            self.anchor_rect = button_rect;
            true
        } else {
            false
        }
    }

    pub fn close(&mut self) {
        self.open_app_id = None;
    }

    pub fn is_open(&self) -> bool {
        self.open_app_id.is_some()
    }

    pub fn active_list(&self) -> Option<&AppJumpList> {
        let id = self.open_app_id.as_deref()?;
        self.get(id)
    }

    /// Visible categories for the active app (empty on Win95..Vista classic menu).
    pub fn visible_categories(&self) -> &[JumpListCategory] {
        if !self.edition.supports_jump_lists() {
            return &[];
        }
        self.active_list()
            .map(|l| l.categories.as_slice())
            .unwrap_or(&[])
    }

    /// Footer actions for the active app.
    pub fn visible_footer_actions(&self) -> Vec<JumpListFooterAction> {
        self.active_list()
            .map(|l| l.footer_actions(self.edition))
            .unwrap_or_default()
    }

    /// Invokes a Jump List destination/task item by ID and closes the menu.
    pub fn invoke_item(&mut self, item_id: &str) -> Option<JumpListOutcome> {
        let app_id = self.open_app_id.clone()?;
        let list = self.get(&app_id)?;
        for cat in &list.categories {
            if let Some(item) = cat.items.iter().find(|i| i.id == item_id) {
                let outcome = JumpListOutcome::ExecuteItem {
                    app_id,
                    item_id: item.id.clone(),
                    command: item.command.clone(),
                    arguments: item.arguments.clone(),
                    requires_elevation: item.requires_elevation,
                };
                self.close();
                return Some(outcome);
            }
        }
        None
    }

    /// Invokes a footer action (`Pin to taskbar`, `Unpin from taskbar`, `Close window`, etc.).
    pub fn invoke_footer(&mut self, action: JumpListFooterAction) -> Option<JumpListOutcome> {
        let app_id = self.open_app_id.clone()?;
        let list = self.get_mut(&app_id)?;
        let outcome = match action {
            JumpListFooterAction::LaunchApp => JumpListOutcome::LaunchApp(app_id),
            JumpListFooterAction::PinToTaskbar => {
                list.pinned_to_taskbar = true;
                JumpListOutcome::ToggleTaskbarPin {
                    app_id,
                    pinned: true,
                }
            }
            JumpListFooterAction::UnpinFromTaskbar => {
                list.pinned_to_taskbar = false;
                JumpListOutcome::ToggleTaskbarPin {
                    app_id,
                    pinned: false,
                }
            }
            JumpListFooterAction::CloseWindow => {
                list.open_window_count = list.open_window_count.saturating_sub(1);
                JumpListOutcome::CloseWindow(app_id)
            }
            JumpListFooterAction::CloseAllWindows => {
                list.open_window_count = 0;
                JumpListOutcome::CloseAllWindows(app_id)
            }
            other @ (JumpListFooterAction::Restore
            | JumpListFooterAction::Minimize
            | JumpListFooterAction::Maximize) => JumpListOutcome::ClassicWindowAction {
                app_id,
                action: other,
            },
        };
        self.close();
        Some(outcome)
    }

    /// Computes popup bounding rect anchored to the taskbar button and clamped inside the monitor.
    pub fn popup_rect(&self, monitor: Rect, taskbar_rect: Rect) -> Option<Rect> {
        let list = self.active_list()?;
        let width = if self.edition.supports_jump_lists() { 268 } else { 180 };
        let item_rows: i32 = if self.edition.supports_jump_lists() {
            list.categories
                .iter()
                .map(|c| 1 + c.items.len() as i32)
                .sum()
        } else {
            0
        };
        let footer_rows = list.footer_actions(self.edition).len() as i32;
        let height = (16 + item_rows * 26 + footer_rows * 28).clamp(80, monitor.height - 24);

        let x = self
            .anchor_rect
            .x
            .clamp(monitor.x + 4, (monitor.right() - width - 4).max(monitor.x + 4));
        let y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
            (taskbar_rect.y - height - 6).max(monitor.y + 4)
        } else {
            (taskbar_rect.bottom() + 6).min(monitor.bottom() - height - 4)
        };
        Some(Rect::new(x, y, width, height))
    }
}
