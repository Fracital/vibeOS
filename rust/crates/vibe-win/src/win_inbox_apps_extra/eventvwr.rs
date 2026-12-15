//! `eventvwr.exe`: Windows Event Viewer.
//!
//! Manages Windows Logs channels (Application, Security, Setup, System),
//! severity filtering (Critical, Error, Warning, Information), General and
//! XML event detail panes, Clear Log operations, interactive mouse/keyboard
//! handling, and RGBA32 rendering through `crate::ported::text_render`.

use std::collections::{BTreeMap, BTreeSet};

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};

/// Default profile identity displayed in Event Viewer.
pub const EVENTVWR_OWNER_NAME: &str = "Darcy Reed";
pub const EVENTVWR_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const EVENTVWR_USER_PROFILE: &str = r"C:\Users\user";

/// Standard Windows Event Log channels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EventChannel {
    Application,
    Security,
    Setup,
    System,
}

impl EventChannel {
    pub fn all() -> &'static [EventChannel] {
        &[
            EventChannel::Application,
            EventChannel::Security,
            EventChannel::Setup,
            EventChannel::System,
        ]
    }

    pub fn as_str(self) -> &'static str {
        match self {
            EventChannel::Application => "Application",
            EventChannel::Security => "Security",
            EventChannel::Setup => "Setup",
            EventChannel::System => "System",
        }
    }

    pub fn next(self) -> Self {
        match self {
            EventChannel::Application => EventChannel::Security,
            EventChannel::Security => EventChannel::Setup,
            EventChannel::Setup => EventChannel::System,
            EventChannel::System => EventChannel::Application,
        }
    }

    pub fn prev(self) -> Self {
        match self {
            EventChannel::Application => EventChannel::System,
            EventChannel::Security => EventChannel::Application,
            EventChannel::Setup => EventChannel::Security,
            EventChannel::System => EventChannel::Setup,
        }
    }
}

/// Active tab in the lower event detail pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventDetailTab {
    General,
    DetailsXml,
}

/// Event severity levels matching Windows Event Log level codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EventLevel {
    Critical = 1,
    Error = 2,
    Warning = 3,
    Information = 4,
}

impl EventLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            EventLevel::Critical => "Critical",
            EventLevel::Error => "Error",
            EventLevel::Warning => "Warning",
            EventLevel::Information => "Information",
        }
    }
}

/// A single Windows Event Log entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRecord {
    pub record_id: u64,
    pub channel: EventChannel,
    pub level: EventLevel,
    pub timestamp_utc: String,
    pub source: String,
    pub event_id: u32,
    pub task_category: String,
    pub computer: String,
    pub message: String,
}

impl EventRecord {
    /// Renders the Event Viewer "Details -> XML View" representation.
    pub fn to_event_xml(&self) -> String {
        format!(
            "<Event xmlns=\"http://schemas.microsoft.com/win/2004/08/events/event\">\n\
             \x20 <System>\n\
             \x20   <Provider Name=\"{}\" />\n\
             \x20   <EventID>{}</EventID>\n\
             \x20   <Level>{}</Level>\n\
             \x20   <TimeCreated SystemTime=\"{}\" />\n\
             \x20   <EventRecordID>{}</EventRecordID>\n\
             \x20   <Channel>{}</Channel>\n\
             \x20   <Computer>{}</Computer>\n\
             \x20 </System>\n\
             \x20 <EventData>\n\
             \x20   <Data>{}</Data>\n\
             \x20 </EventData>\n\
             </Event>",
            xml_escape(&self.source),
            self.event_id,
            self.level as u8,
            xml_escape(&self.timestamp_utc),
            self.record_id,
            self.channel.as_str(),
            xml_escape(&self.computer),
            xml_escape(&self.message),
        )
    }

    /// Renders the Event Viewer "General" detail pane text.
    pub fn to_general_pane(&self) -> String {
        format!(
            "Log Name:      {}\nSource:        {}\nDate:          {}\nEvent ID:      {}\nTask Category: {}\nLevel:         {}\nComputer:      {}\nDescription:\n{}",
            self.channel.as_str(),
            self.source,
            self.timestamp_utc,
            self.event_id,
            self.task_category,
            self.level.as_str(),
            self.computer,
            self.message,
        )
    }
}

/// Filter criteria for `EventViewerApp::query`.
#[derive(Debug, Clone, Default)]
pub struct EventFilter {
    pub levels: BTreeSet<EventLevel>,
    pub event_id: Option<u32>,
    pub source_contains: Option<String>,
    pub text_contains: Option<String>,
}

/// `eventvwr.exe` application state.
#[derive(Debug, Clone)]
pub struct EventViewerApp {
    logs: BTreeMap<EventChannel, Vec<EventRecord>>,
    next_record_id: u64,
    pub selected_channel: EventChannel,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub selected_event_index: usize,
    pub detail_tab: EventDetailTab,
    pub active_filter: EventFilter,
    pub filter_text_focused: bool,
    pub filter_input: String,
    pub status_message: String,
}

impl Default for EventViewerApp {
    fn default() -> Self {
        Self::new()
    }
}

impl EventViewerApp {
    pub fn new() -> Self {
        let mut logs = BTreeMap::new();
        for ch in [
            EventChannel::Application,
            EventChannel::Security,
            EventChannel::Setup,
            EventChannel::System,
        ] {
            logs.insert(ch, Vec::new());
        }
        let mut app = Self {
            logs,
            next_record_id: 1,
            selected_channel: EventChannel::System,
            owner_name: EVENTVWR_OWNER_NAME.to_string(),
            owner_email: EVENTVWR_OWNER_EMAIL.to_string(),
            user_profile: EVENTVWR_USER_PROFILE.to_string(),
            selected_event_index: 0,
            detail_tab: EventDetailTab::General,
            active_filter: EventFilter::default(),
            filter_text_focused: false,
            filter_input: String::new(),
            status_message: "Event Viewer (Local) - System log".to_string(),
        };
        app.seed_default_events();
        app
    }

    fn seed_default_events(&mut self) {
        self.log_event(
            EventChannel::System,
            EventLevel::Information,
            "2026-12-13T05:00:01Z",
            "EventLog",
            6005,
            "None",
            "The Event log service was started.",
        );
        self.log_event(
            EventChannel::System,
            EventLevel::Warning,
            "2026-12-13T05:01:10Z",
            "Disk",
            153,
            "None",
            "The IO operation at logical block address 0x1000 for Disk 0 was retried.",
        );
        self.log_event(
            EventChannel::System,
            EventLevel::Critical,
            "2026-12-13T05:02:00Z",
            "Microsoft-Windows-Kernel-Power",
            41,
            "(63)",
            "The system has rebooted without cleanly shutting down first.",
        );
        self.log_event(
            EventChannel::Application,
            EventLevel::Error,
            "2026-12-13T05:03:00Z",
            "Application Error",
            1000,
            "Application Crashing Events",
            "Faulting application name: sample.exe, version: 1.0.0.0.",
        );
        self.log_event(
            EventChannel::Security,
            EventLevel::Information,
            "2026-12-13T05:03:30Z",
            "Microsoft-Windows-Security-Auditing",
            4624,
            "Logon",
            r"An account was successfully logged on: Darcy Reed (darcy.reed@vibeos.local), profile C:\Users\user.",
        );
        self.log_event(
            EventChannel::Setup,
            EventLevel::Information,
            "2026-12-13T05:04:00Z",
            "Microsoft-Windows-Servicing",
            2,
            "None",
            "Package KB5034441 was successfully changed to the Installed state.",
        );
    }

    /// Appends a new event to the specified channel and returns its record ID.
    #[allow(clippy::too_many_arguments)]
    pub fn log_event(
        &mut self,
        channel: EventChannel,
        level: EventLevel,
        timestamp_utc: &str,
        source: &str,
        event_id: u32,
        task_category: &str,
        message: &str,
    ) -> u64 {
        let id = self.next_record_id;
        self.next_record_id += 1;
        let rec = EventRecord {
            record_id: id,
            channel,
            level,
            timestamp_utc: timestamp_utc.to_string(),
            source: source.to_string(),
            event_id,
            task_category: task_category.to_string(),
            computer: "VIBEOS-PC".to_string(),
            message: message.to_string(),
        };
        if let Some(vec) = self.logs.get_mut(&channel) {
            vec.push(rec);
        }
        id
    }

    /// Queries events in `channel` matching `filter`.
    pub fn query(&self, channel: EventChannel, filter: &EventFilter) -> Vec<&EventRecord> {
        let Some(entries) = self.logs.get(&channel) else {
            return Vec::new();
        };
        entries
            .iter()
            .filter(|rec| {
                if !filter.levels.is_empty() && !filter.levels.contains(&rec.level) {
                    return false;
                }
                if let Some(eid) = filter.event_id {
                    if rec.event_id != eid {
                        return false;
                    }
                }
                if let Some(ref src) = filter.source_contains {
                    if !rec
                        .source
                        .to_ascii_lowercase()
                        .contains(&src.to_ascii_lowercase())
                    {
                        return false;
                    }
                }
                if let Some(ref txt) = filter.text_contains {
                    let needle = txt.to_ascii_lowercase();
                    if !rec.message.to_ascii_lowercase().contains(&needle)
                        && !rec.source.to_ascii_lowercase().contains(&needle)
                    {
                        return false;
                    }
                }
                true
            })
            .collect()
    }

    /// Clears all events from `channel` and optionally records a Windows clear-log audit event.
    pub fn clear_log(&mut self, channel: EventChannel, record_clear_event: bool) -> usize {
        let cleared = self
            .logs
            .get_mut(&channel)
            .map(|v| {
                let n = v.len();
                v.clear();
                n
            })
            .unwrap_or(0);

        if record_clear_event {
            let (src, eid, msg) = match channel {
                EventChannel::Security => (
                    "Microsoft-Windows-Eventlog",
                    1102,
                    "The audit log was cleared.",
                ),
                _ => (
                    "Microsoft-Windows-Eventlog",
                    104,
                    "The log file was cleared.",
                ),
            };
            self.log_event(
                channel,
                EventLevel::Information,
                "2026-12-13T05:10:00Z",
                src,
                eid,
                "Log clear",
                msg,
            );
        }
        cleared
    }

    /// Total events stored in `channel`.
    pub fn count(&self, channel: EventChannel) -> usize {
        self.logs.get(&channel).map(|v| v.len()).unwrap_or(0)
    }

    /// Returns currently visible events in `selected_channel` matching `active_filter`.
    pub fn visible_events(&self) -> Vec<&EventRecord> {
        self.query(self.selected_channel, &self.active_filter)
    }

    fn sync_filter_text(&mut self) {
        if self.filter_input.trim().is_empty() {
            self.active_filter.text_contains = None;
        } else {
            self.active_filter.text_contains = Some(self.filter_input.clone());
        }
        self.selected_event_index = 0;
    }

    /// Handles a left mouse click at `(x, y)` in a viewport of `(width, height)`.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let wi = width.max(520) as i32;
        let hi = height.max(360) as i32;
        if x < 0 || y < 0 || x >= wi || y >= hi {
            return false;
        }

        // Top filter bar (y: 30..62)
        if (30..=62).contains(&y) {
            // Severity checkboxes: Crit, Err, Warn, Info
            let levels = [
                (12, EventLevel::Critical),
                (76, EventLevel::Error),
                (136, EventLevel::Warning),
                (204, EventLevel::Information),
            ];
            for (bx, lvl) in levels {
                if x >= bx && x < bx + 58 {
                    if self.active_filter.levels.contains(&lvl) {
                        self.active_filter.levels.remove(&lvl);
                    } else {
                        self.active_filter.levels.insert(lvl);
                    }
                    self.selected_event_index = 0;
                    self.status_message = format!("Toggled filter: {}", lvl.as_str());
                    return true;
                }
            }

            // Search box
            let search_x = 274;
            let search_w = (wi - 456).max(90);
            if x >= search_x && x < search_x + search_w {
                self.filter_text_focused = true;
                self.status_message = "Filter search active".to_string();
                return true;
            }

            // Clear Filter button
            let cf_x = wi - 174;
            if x >= cf_x && x < cf_x + 82 {
                self.active_filter = EventFilter::default();
                self.filter_input.clear();
                self.filter_text_focused = false;
                self.selected_event_index = 0;
                self.status_message = "Cleared event filters".to_string();
                return true;
            }

            // Clear Log button
            let cl_x = wi - 86;
            if x >= cl_x && x < cl_x + 78 {
                let n = self.clear_log(self.selected_channel, true);
                self.selected_event_index = 0;
                self.status_message = format!(
                    "Cleared {} event(s) from {}",
                    n,
                    self.selected_channel.as_str()
                );
                return true;
            }
        }

        self.filter_text_focused = false;

        // Left channel tree (x: 8..164)
        if x >= 8 && x < 164 && y >= 68 && y < hi - 22 {
            for (i, &ch) in EventChannel::all().iter().enumerate() {
                let ry = 92 + (i as i32) * 26;
                if y >= ry && y < ry + 24 {
                    self.selected_channel = ch;
                    self.selected_event_index = 0;
                    self.status_message = format!("Selected log: {}", ch.as_str());
                    return true;
                }
            }
        }

        // Right split: top event list vs bottom detail pane
        let right_x = 172;
        let split_y = ((hi - 88) / 2).max(168);
        if x >= right_x && x < wi - 8 {
            // Event list rows (y: 90..split_y)
            if y >= 90 && y < split_y {
                let row_idx = ((y - 90) / 22) as usize;
                let count = self.visible_events().len();
                if row_idx < count {
                    self.selected_event_index = row_idx;
                    self.status_message = format!(
                        "Selected event #{} in {}",
                        row_idx + 1,
                        self.selected_channel.as_str()
                    );
                    return true;
                }
            }

            // Detail pane tabs (y: split_y+4..split_y+26)
            if y >= split_y + 4 && y <= split_y + 26 {
                if x >= right_x + 4 && x < right_x + 86 {
                    self.detail_tab = EventDetailTab::General;
                    self.status_message = "Detail view: General".to_string();
                    return true;
                }
                if x >= right_x + 90 && x < right_x + 194 {
                    self.detail_tab = EventDetailTab::DetailsXml;
                    self.status_message = "Detail view: Details (XML)".to_string();
                    return true;
                }
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            0x26 => {
                // VK_UP
                if self.selected_event_index > 0 {
                    self.selected_event_index -= 1;
                    return true;
                }
                false
            }
            0x28 => {
                // VK_DOWN
                let count = self.visible_events().len();
                if self.selected_event_index + 1 < count {
                    self.selected_event_index += 1;
                    return true;
                }
                false
            }
            0x09 => {
                // VK_TAB toggles General / Details (XML)
                self.detail_tab = match self.detail_tab {
                    EventDetailTab::General => EventDetailTab::DetailsXml,
                    EventDetailTab::DetailsXml => EventDetailTab::General,
                };
                true
            }
            0x27 => {
                // VK_RIGHT cycles channel forward
                self.selected_channel = self.selected_channel.next();
                self.selected_event_index = 0;
                self.status_message = format!("Selected log: {}", self.selected_channel.as_str());
                true
            }
            0x25 => {
                // VK_LEFT cycles channel backward
                self.selected_channel = self.selected_channel.prev();
                self.selected_event_index = 0;
                self.status_message = format!("Selected log: {}", self.selected_channel.as_str());
                true
            }
            0x08 => {
                // VK_BACK
                if self.filter_text_focused && !self.filter_input.is_empty() {
                    self.filter_input.pop();
                    self.sync_filter_text();
                    return true;
                }
                false
            }
            0x1B => {
                // VK_ESCAPE
                if !self.filter_input.is_empty() || self.filter_text_focused {
                    self.filter_input.clear();
                    self.filter_text_focused = false;
                    self.sync_filter_text();
                    return true;
                }
                false
            }
            0x74 => {
                // VK_F5 refresh
                let count = self.visible_events().len();
                self.status_message = format!(
                    "Refreshed {} ({} visible events)",
                    self.selected_channel.as_str(),
                    count
                );
                true
            }
            _ => false,
        }
    }

    /// Handles printable text input for the event filter search box.
    pub fn handle_char(&mut self, ch: char) -> bool {
        if !self.filter_text_focused || ch.is_control() {
            return false;
        }
        if ch.is_ascii() && self.filter_input.len() < 48 {
            self.filter_input.push(ch);
            self.sync_filter_text();
            self.status_message = format!("Filter: {}", self.filter_input);
            return true;
        }
        false
    }

    /// Renders Event Viewer to an RGBA32 framebuffer using `crate::ported::text_render`.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(520) as usize;
        let h = height.max(360) as usize;
        let wi = w as i32;
        let hi = h as i32;
        let mut buf = vec![0xFFu8; w * h * 4];

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xBD, 0xBD, 0xBD, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted = [0x58, 0x58, 0x58, 0xFF];
        let accent = [0x00, 0x66, 0xCC, 0xFF];
        let sel_bg = [0xD6, 0xEA, 0xFA, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header bar
        fill_rect(&mut buf, w, 0, 0, wi, 28, [0xE4, 0xE8, 0xF0, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            6,
            "Event Viewer",
            fg,
            TextStyle::bold(12.0),
            170,
        );
        let id_line = format!(
            "{} <{}> | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            176,
            7,
            &id_line,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        // Filter bar (y: 28..62)
        fill_rect(&mut buf, w, 0, 28, wi, 34, [0xEC, 0xEC, 0xEC, 0xFF]);
        stroke_rect(&mut buf, w, 0, 28, wi, 34, border);

        let level_boxes = [
            (12, "Crit", EventLevel::Critical, [0xC6, 0x28, 0x28, 0xFF]),
            (76, "Err", EventLevel::Error, [0xD8, 0x43, 0x15, 0xFF]),
            (136, "Warn", EventLevel::Warning, [0xD4, 0x88, 0x06, 0xFF]),
            (204, "Info", EventLevel::Information, accent),
        ];
        for (bx, lbl, lvl, col) in level_boxes {
            fill_rect(&mut buf, w, bx, 39, 12, 12, surface);
            stroke_rect(&mut buf, w, bx, 39, 12, 12, [0x44, 0x44, 0x44, 0xFF]);
            if self.active_filter.levels.contains(&lvl) {
                fill_rect(&mut buf, w, bx + 3, 42, 6, 6, col);
            }
            draw_text_rgba32(
                &mut buf,
                w,
                bx + 16,
                38,
                lbl,
                fg,
                TextStyle::regular(10.0),
                bx + 58,
            );
        }

        // Search input box
        let search_x = 274;
        let search_w = (wi - 456).max(90);
        fill_rect(&mut buf, w, search_x, 34, search_w, 22, surface);
        let search_border = if self.filter_text_focused { accent } else { border };
        stroke_rect(&mut buf, w, search_x, 34, search_w, 22, search_border);
        let search_txt = if self.filter_input.is_empty() {
            "Filter text..."
        } else {
            &self.filter_input
        };
        let search_fg = if self.filter_input.is_empty() { muted } else { fg };
        draw_text_rgba32(
            &mut buf,
            w,
            search_x + 6,
            39,
            search_txt,
            search_fg,
            TextStyle::regular(10.0),
            search_x + search_w - 4,
        );

        draw_button(&mut buf, w, wi - 174, 34, 82, 22, "Clear Filter", fg);
        draw_button(&mut buf, w, wi - 86, 34, 78, 22, "Clear Log", fg);

        // Left navigation tree
        let tree_x = 8;
        let tree_y = 68;
        let tree_w = 156;
        let tree_h = hi - 94;
        fill_rect(&mut buf, w, tree_x, tree_y, tree_w, tree_h, surface);
        stroke_rect(&mut buf, w, tree_x, tree_y, tree_w, tree_h, border);
        draw_text_rgba32(
            &mut buf,
            w,
            tree_x + 8,
            tree_y + 6,
            "Windows Logs",
            fg,
            TextStyle::bold(10.5),
            tree_x + tree_w - 6,
        );
        for (i, &ch) in EventChannel::all().iter().enumerate() {
            let ry = 92 + (i as i32) * 26;
            if ch == self.selected_channel {
                fill_rect(&mut buf, w, tree_x + 2, ry, tree_w - 4, 22, sel_bg);
            }
            let lbl = format!("{} ({})", ch.as_str(), self.count(ch));
            draw_text_rgba32(
                &mut buf,
                w,
                tree_x + 14,
                ry + 4,
                &lbl,
                fg,
                TextStyle::regular(10.5),
                tree_x + tree_w - 6,
            );
        }

        // Right split: top event list
        let right_x = 172;
        let right_w = wi - right_x - 8;
        let split_y = ((hi - 88) / 2).max(168);
        let list_h = split_y - tree_y;
        fill_rect(&mut buf, w, right_x, tree_y, right_w, list_h, surface);
        stroke_rect(&mut buf, w, right_x, tree_y, right_w, list_h, border);

        // Column header
        fill_rect(&mut buf, w, right_x + 1, tree_y + 1, right_w - 2, 20, [0xEC, 0xEC, 0xEC, 0xFF]);
        let col_lvl = right_x + 6;
        let col_src = right_x + 86;
        let col_id = right_x + right_w - 62;
        draw_text_rgba32(&mut buf, w, col_lvl, tree_y + 4, "Level", fg, TextStyle::bold(10.0), col_src - 4);
        draw_text_rgba32(&mut buf, w, col_src, tree_y + 4, "Source", fg, TextStyle::bold(10.0), col_id - 4);
        draw_text_rgba32(&mut buf, w, col_id, tree_y + 4, "Event ID", fg, TextStyle::bold(10.0), right_x + right_w - 4);

        let visible = self.visible_events();
        let selected_idx = self.selected_event_index.min(visible.len().saturating_sub(1));
        for (i, rec) in visible.iter().enumerate() {
            let ry = 90 + (i as i32) * 22;
            if ry + 20 > split_y {
                break;
            }
            if i == selected_idx {
                fill_rect(&mut buf, w, right_x + 2, ry, right_w - 4, 20, sel_bg);
            }
            let lvl_col = match rec.level {
                EventLevel::Critical => [0xC6, 0x28, 0x28, 0xFF],
                EventLevel::Error => [0xD8, 0x43, 0x15, 0xFF],
                EventLevel::Warning => [0xB3, 0x6B, 0x00, 0xFF],
                EventLevel::Information => accent,
            };
            draw_text_rgba32(&mut buf, w, col_lvl, ry + 4, rec.level.as_str(), lvl_col, TextStyle::bold(10.0), col_src - 4);
            draw_text_rgba32(&mut buf, w, col_src, ry + 4, &rec.source, fg, TextStyle::regular(10.0), col_id - 4);
            draw_text_rgba32(&mut buf, w, col_id, ry + 4, &rec.event_id.to_string(), muted, TextStyle::regular(10.0), right_x + right_w - 4);
        }

        // Bottom detail pane
        let detail_y = split_y + 4;
        let detail_h = (hi - 24 - detail_y).max(60);
        fill_rect(&mut buf, w, right_x, detail_y, right_w, detail_h, surface);
        stroke_rect(&mut buf, w, right_x, detail_y, right_w, detail_h, border);

        // Tabs: General | Details (XML)
        let gen_active = self.detail_tab == EventDetailTab::General;
        fill_rect(
            &mut buf,
            w,
            right_x + 4,
            detail_y + 2,
            82,
            20,
            if gen_active { sel_bg } else { [0xEC, 0xEC, 0xEC, 0xFF] },
        );
        stroke_rect(&mut buf, w, right_x + 4, detail_y + 2, 82, 20, border);
        draw_text_rgba32(&mut buf, w, right_x + 14, detail_y + 6, "General", fg, TextStyle::bold(10.0), right_x + 84);

        fill_rect(
            &mut buf,
            w,
            right_x + 90,
            detail_y + 2,
            104,
            20,
            if !gen_active { sel_bg } else { [0xEC, 0xEC, 0xEC, 0xFF] },
        );
        stroke_rect(&mut buf, w, right_x + 90, detail_y + 2, 104, 20, border);
        draw_text_rgba32(&mut buf, w, right_x + 98, detail_y + 6, "Details (XML)", fg, TextStyle::bold(10.0), right_x + 190);

        // Render selected event details
        let body_text = if let Some(rec) = visible.get(selected_idx) {
            match self.detail_tab {
                EventDetailTab::General => rec.to_general_pane(),
                EventDetailTab::DetailsXml => rec.to_event_xml(),
            }
        } else {
            "No events match the current filter.".to_string()
        };

        for (li, line) in body_text.lines().enumerate() {
            let ly = detail_y + 28 + (li as i32) * 15;
            if ly + 14 > detail_y + detail_h - 2 {
                break;
            }
            draw_text_rgba32(
                &mut buf,
                w,
                right_x + 8,
                ly,
                line,
                fg,
                TextStyle::regular(9.5),
                right_x + right_w - 8,
            );
        }

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
            &self.status_message,
            muted,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

fn draw_button(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    fg: [u8; 4],
) {
    fill_rect(buf, stride_px, x, y, w, h, [0xE1, 0xE1, 0xE1, 0xFF]);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    let tw = measure_text_px(label, TextStyle::regular(10.0));
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(
        buf,
        stride_px,
        tx,
        y + 5,
        label,
        fg,
        TextStyle::regular(10.0),
        x + w - 4,
    );
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eventvwr_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = EventViewerApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 640u32;
        let h = 420u32;
        let fb_initial = app.render_rgba32(w, h);

        // Select second event in System channel via VK_DOWN
        assert!(app.handle_keydown(0x28));
        assert_eq!(app.selected_event_index, 1);
        let fb_row1 = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_row1);

        // Switch detail pane to XML via VK_TAB
        assert!(app.handle_keydown(0x09));
        assert_eq!(app.detail_tab, EventDetailTab::DetailsXml);
        let fb_xml = app.render_rgba32(w, h);
        assert_ne!(fb_row1, fb_xml);

        // Click Security channel in left tree (index 1 -> y = 92 + 26 = 118)
        assert!(app.handle_mouse_click(60, 124, w, h));
        assert_eq!(app.selected_channel, EventChannel::Security);
        let fb_sec = app.render_rgba32(w, h);
        assert_ne!(fb_xml, fb_sec);

        // Click search box and type "Darcy" to filter Security logon event
        assert!(app.handle_mouse_click(300, 44, w, h));
        for ch in "Darcy".chars() {
            assert!(app.handle_char(ch));
        }
        assert_eq!(app.visible_events().len(), 1);
        let fb_filtered = app.render_rgba32(w, h);
        assert_ne!(fb_sec, fb_filtered);

        // Click Critical severity checkbox to filter out Information event
        assert!(app.handle_mouse_click(24, 44, w, h));
        assert_eq!(app.visible_events().len(), 0);
        let fb_empty = app.render_rgba32(w, h);
        assert_ne!(fb_filtered, fb_empty);

        // Verify host TrueType text renderer draw & measure callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
