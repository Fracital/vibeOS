//! `eventvwr.exe`: Windows Event Viewer.
//!
//! Manages Windows Logs channels (Application, Security, Setup, System),
//! severity filtering (Critical, Error, Warning, Information), General and
//! XML event detail panes, and Clear Log operations.

use std::collections::{BTreeMap, BTreeSet};

/// Standard Windows Event Log channels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EventChannel {
    Application,
    Security,
    Setup,
    System,
}

impl EventChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            EventChannel::Application => "Application",
            EventChannel::Security => "Security",
            EventChannel::Setup => "Setup",
            EventChannel::System => "System",
        }
    }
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
            "An account was successfully logged on.",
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
