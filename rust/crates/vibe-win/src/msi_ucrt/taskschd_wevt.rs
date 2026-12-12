//! `taskschd.dll` COM XML Task Definition parser/serializer and `wevtapi.dll`
//! Windows Event Log `EvtRender` XML renderer.
//!
//! Zero external dependencies and fully compatible with `wasm32-unknown-unknown`.

use std::collections::BTreeMap;
use std::fmt;

/// Task Scheduler 2.0 XML namespace.
pub const TASK_XML_NS: &str = "http://schemas.microsoft.com/windows/2004/02/mit/task";

/// Windows Event Log XML namespace.
pub const EVENT_XML_NS: &str = "http://schemas.microsoft.com/win/2004/08/events/event";

// ============================================================================
// XML Escaping & Minimal Zero-Dep XML DOM Parser
// ============================================================================

pub fn xml_escape_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn xml_escape_attr(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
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

fn xml_unescape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi) = input[i + 1..].find(';') {
                let entity = &input[i + 1..i + 1 + semi];
                let decoded = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    s if s.starts_with("#x") || s.starts_with("#X") => {
                        u32::from_str_radix(&s[2..], 16).ok().and_then(char::from_u32)
                    }
                    s if s.starts_with('#') => s[1..].parse::<u32>().ok().and_then(char::from_u32),
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push(ch);
                    i += semi + 2;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[derive(Debug, Clone)]
struct XmlNode {
    name: String,
    attrs: BTreeMap<String, String>,
    text: String,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.name == name)
    }

    fn child_text(&self, name: &str) -> Option<String> {
        self.child(name).map(|c| c.text.trim().to_string())
    }

    fn child_bool(&self, name: &str) -> Option<bool> {
        self.child_text(name).and_then(|s| match s.to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        })
    }

    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.get(name).map(String::as_str)
    }
}

struct XmlParser<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> XmlParser<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn skip_ws_and_misc(&mut self) {
        loop {
            while let Some(ch) = self.rest().chars().next() {
                if ch.is_whitespace() {
                    self.pos += ch.len_utf8();
                } else {
                    break;
                }
            }
            if self.rest().starts_with("<?") {
                if let Some(end) = self.rest().find("?>") {
                    self.pos += end + 2;
                    continue;
                }
            }
            if self.rest().starts_with("<!--") {
                if let Some(end) = self.rest().find("-->") {
                    self.pos += end + 3;
                    continue;
                }
            }
            break;
        }
    }

    fn parse_name(&mut self) -> Result<String, String> {
        let start = self.pos;
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | ':' | '.') {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if self.pos == start {
            return Err(format!("expected XML name at offset {}", self.pos));
        }
        Ok(self.src[start..self.pos].to_string())
    }

    fn skip_ws(&mut self) {
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn parse_element(&mut self) -> Result<XmlNode, String> {
        self.skip_ws_and_misc();
        if !self.rest().starts_with('<') {
            return Err(format!("expected '<' at offset {}", self.pos));
        }
        self.pos += 1;
        let name = self.parse_name()?;
        let mut attrs = BTreeMap::new();

        loop {
            self.skip_ws();
            if self.rest().starts_with("/>") {
                self.pos += 2;
                return Ok(XmlNode {
                    name,
                    attrs,
                    text: String::new(),
                    children: Vec::new(),
                });
            }
            if self.rest().starts_with('>') {
                self.pos += 1;
                break;
            }
            let attr_name = self.parse_name()?;
            self.skip_ws();
            if !self.rest().starts_with('=') {
                return Err(format!("expected '=' after attribute '{attr_name}'"));
            }
            self.pos += 1;
            self.skip_ws();
            let quote = self
                .rest()
                .chars()
                .next()
                .filter(|&c| c == '"' || c == '\'')
                .ok_or_else(|| format!("expected quote for attribute '{attr_name}'"))?;
            self.pos += 1;
            let val_start = self.pos;
            let end_rel = self
                .rest()
                .find(quote)
                .ok_or_else(|| format!("unterminated attribute '{attr_name}'"))?;
            let raw_val = &self.src[val_start..val_start + end_rel];
            self.pos = val_start + end_rel + 1;
            attrs.insert(attr_name, xml_unescape(raw_val));
        }

        let mut text = String::new();
        let mut children = Vec::new();
        loop {
            if self.rest().is_empty() {
                return Err(format!("unclosed XML element '<{name}>'"));
            }
            if self.rest().starts_with("</") {
                self.pos += 2;
                let close_name = self.parse_name()?;
                self.skip_ws();
                if !self.rest().starts_with('>') {
                    return Err(format!("expected '>' in closing tag '</{close_name}>'"));
                }
                self.pos += 1;
                if close_name != name {
                    return Err(format!(
                        "mismatched closing tag: expected '</{name}>', found '</{close_name}>'"
                    ));
                }
                break;
            }
            if self.rest().starts_with("<!--") {
                let end = self
                    .rest()
                    .find("-->")
                    .ok_or_else(|| "unterminated XML comment".to_string())?;
                self.pos += end + 3;
                continue;
            }
            if self.rest().starts_with("<![CDATA[") {
                self.pos += 9;
                let end = self
                    .rest()
                    .find("]]>")
                    .ok_or_else(|| "unterminated CDATA section".to_string())?;
                text.push_str(&self.rest()[..end]);
                self.pos += end + 3;
                continue;
            }
            if self.rest().starts_with('<') {
                children.push(self.parse_element()?);
            } else {
                let next_lt = self.rest().find('<').unwrap_or(self.rest().len());
                text.push_str(&xml_unescape(&self.rest()[..next_lt]));
                self.pos += next_lt;
            }
        }

        Ok(XmlNode {
            name,
            attrs,
            text,
            children,
        })
    }
}

// ============================================================================
// `taskschd.dll` COM Wrapper & XML Task Definition
// ============================================================================

/// Error returned by `taskschd.dll` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskSchdError {
    XmlParse(String),
    NotConnected,
    FolderNotFound(String),
    TaskNotFound(String),
    InvalidDefinition(String),
}

impl fmt::Display for TaskSchdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::XmlParse(msg) => write!(f, "taskschd XML parse error: {msg}"),
            Self::NotConnected => write!(f, "ITaskService not connected"),
            Self::FolderNotFound(p) => write!(f, "task folder not found: {p}"),
            Self::TaskNotFound(n) => write!(f, "registered task not found: {n}"),
            Self::InvalidDefinition(msg) => write!(f, "invalid task definition: {msg}"),
        }
    }
}

/// `IRegistrationInfo` metadata block.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RegistrationInfo {
    pub date: Option<String>,
    pub author: Option<String>,
    pub description: Option<String>,
    pub uri: Option<String>,
    pub source: Option<String>,
    pub version: Option<String>,
}

/// Repetition pattern inside a trigger (`<Repetition>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepetitionPattern {
    pub interval: String,
    pub duration: Option<String>,
    pub stop_at_duration_end: bool,
}

/// Calendar trigger schedule type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CalendarSchedule {
    Daily { days_interval: u32 },
    Weekly { weeks_interval: u32, days_of_week: Vec<String> },
}

/// Trigger in `<Triggers>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskTrigger {
    BootTrigger {
        enabled: bool,
        delay: Option<String>,
        start_boundary: Option<String>,
    },
    LogonTrigger {
        enabled: bool,
        user_id: Option<String>,
        delay: Option<String>,
        start_boundary: Option<String>,
    },
    TimeTrigger {
        enabled: bool,
        start_boundary: String,
        end_boundary: Option<String>,
        repetition: Option<RepetitionPattern>,
    },
    CalendarTrigger {
        enabled: bool,
        start_boundary: String,
        schedule: CalendarSchedule,
        repetition: Option<RepetitionPattern>,
    },
    IdleTrigger {
        enabled: bool,
    },
    EventTrigger {
        enabled: bool,
        subscription: String,
    },
}

/// Privilege run level for `<Principal>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunLevel {
    LeastPrivilege,
    HighestAvailable,
}

impl RunLevel {
    fn as_xml(self) -> &'static str {
        match self {
            Self::LeastPrivilege => "LeastPrivilege",
            Self::HighestAvailable => "HighestAvailable",
        }
    }

    fn from_xml(s: &str) -> Self {
        if s.eq_ignore_ascii_case("HighestAvailable") {
            Self::HighestAvailable
        } else {
            Self::LeastPrivilege
        }
    }
}

/// Security principal in `<Principals>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskPrincipal {
    pub id: String,
    pub user_id: Option<String>,
    pub group_id: Option<String>,
    pub logon_type: Option<String>,
    pub run_level: RunLevel,
}

/// Settings in `<Settings>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskSettings {
    pub multiple_instances_policy: String,
    pub disallow_start_if_on_batteries: bool,
    pub stop_if_going_on_batteries: bool,
    pub allow_hard_terminate: bool,
    pub start_when_available: bool,
    pub run_only_if_network_available: bool,
    pub enabled: bool,
    pub hidden: bool,
    pub run_only_if_idle: bool,
    pub wake_to_run: bool,
    pub execution_time_limit: String,
    pub priority: u8,
}

impl Default for TaskSettings {
    fn default() -> Self {
        Self {
            multiple_instances_policy: "IgnoreNew".to_string(),
            disallow_start_if_on_batteries: true,
            stop_if_going_on_batteries: true,
            allow_hard_terminate: true,
            start_when_available: false,
            run_only_if_network_available: false,
            enabled: true,
            hidden: false,
            run_only_if_idle: false,
            wake_to_run: false,
            execution_time_limit: "PT72H".to_string(),
            priority: 7,
        }
    }
}

/// Action in `<Actions>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskAction {
    Exec {
        id: Option<String>,
        command: String,
        arguments: Option<String>,
        working_directory: Option<String>,
    },
    ComHandler {
        id: Option<String>,
        class_id: String,
        data: Option<String>,
    },
    ShowMessage {
        id: Option<String>,
        title: String,
        body: String,
    },
}

/// `ITaskDefinition` representing a Windows Task Scheduler 2.0 XML document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskDefinition {
    pub version: String,
    pub registration_info: RegistrationInfo,
    pub triggers: Vec<TaskTrigger>,
    pub principals: Vec<TaskPrincipal>,
    pub settings: TaskSettings,
    pub actions_context: Option<String>,
    pub actions: Vec<TaskAction>,
}

impl Default for TaskDefinition {
    fn default() -> Self {
        Self {
            version: "1.2".to_string(),
            registration_info: RegistrationInfo::default(),
            triggers: Vec::new(),
            principals: Vec::new(),
            settings: TaskSettings::default(),
            actions_context: Some("Author".to_string()),
            actions: Vec::new(),
        }
    }
}

impl TaskDefinition {
    /// Serialize this task definition into Task Scheduler 2.0 XML (`ITaskDefinition::get_XmlText`).
    pub fn to_xml(&self) -> String {
        let mut x = String::with_capacity(512);
        x.push_str("<?xml version=\"1.0\" encoding=\"UTF-16\"?>\n");
        x.push_str(&format!(
            "<Task version=\"{}\" xmlns=\"{TASK_XML_NS}\">\n",
            xml_escape_attr(&self.version)
        ));

        // RegistrationInfo
        x.push_str("  <RegistrationInfo>\n");
        if let Some(ref v) = self.registration_info.date {
            x.push_str(&format!("    <Date>{}</Date>\n", xml_escape_text(v)));
        }
        if let Some(ref v) = self.registration_info.author {
            x.push_str(&format!("    <Author>{}</Author>\n", xml_escape_text(v)));
        }
        if let Some(ref v) = self.registration_info.description {
            x.push_str(&format!(
                "    <Description>{}</Description>\n",
                xml_escape_text(v)
            ));
        }
        if let Some(ref v) = self.registration_info.uri {
            x.push_str(&format!("    <URI>{}</URI>\n", xml_escape_text(v)));
        }
        if let Some(ref v) = self.registration_info.source {
            x.push_str(&format!("    <Source>{}</Source>\n", xml_escape_text(v)));
        }
        if let Some(ref v) = self.registration_info.version {
            x.push_str(&format!("    <Version>{}</Version>\n", xml_escape_text(v)));
        }
        x.push_str("  </RegistrationInfo>\n");

        // Triggers
        x.push_str("  <Triggers>\n");
        for trig in &self.triggers {
            match trig {
                TaskTrigger::BootTrigger {
                    enabled,
                    delay,
                    start_boundary,
                } => {
                    x.push_str("    <BootTrigger>\n");
                    if let Some(sb) = start_boundary {
                        x.push_str(&format!(
                            "      <StartBoundary>{}</StartBoundary>\n",
                            xml_escape_text(sb)
                        ));
                    }
                    x.push_str(&format!("      <Enabled>{enabled}</Enabled>\n"));
                    if let Some(d) = delay {
                        x.push_str(&format!("      <Delay>{}</Delay>\n", xml_escape_text(d)));
                    }
                    x.push_str("    </BootTrigger>\n");
                }
                TaskTrigger::LogonTrigger {
                    enabled,
                    user_id,
                    delay,
                    start_boundary,
                } => {
                    x.push_str("    <LogonTrigger>\n");
                    if let Some(sb) = start_boundary {
                        x.push_str(&format!(
                            "      <StartBoundary>{}</StartBoundary>\n",
                            xml_escape_text(sb)
                        ));
                    }
                    x.push_str(&format!("      <Enabled>{enabled}</Enabled>\n"));
                    if let Some(u) = user_id {
                        x.push_str(&format!("      <UserId>{}</UserId>\n", xml_escape_text(u)));
                    }
                    if let Some(d) = delay {
                        x.push_str(&format!("      <Delay>{}</Delay>\n", xml_escape_text(d)));
                    }
                    x.push_str("    </LogonTrigger>\n");
                }
                TaskTrigger::TimeTrigger {
                    enabled,
                    start_boundary,
                    end_boundary,
                    repetition,
                } => {
                    x.push_str("    <TimeTrigger>\n");
                    if let Some(rep) = repetition {
                        write_repetition(&mut x, rep);
                    }
                    x.push_str(&format!(
                        "      <StartBoundary>{}</StartBoundary>\n",
                        xml_escape_text(start_boundary)
                    ));
                    if let Some(eb) = end_boundary {
                        x.push_str(&format!(
                            "      <EndBoundary>{}</EndBoundary>\n",
                            xml_escape_text(eb)
                        ));
                    }
                    x.push_str(&format!("      <Enabled>{enabled}</Enabled>\n"));
                    x.push_str("    </TimeTrigger>\n");
                }
                TaskTrigger::CalendarTrigger {
                    enabled,
                    start_boundary,
                    schedule,
                    repetition,
                } => {
                    x.push_str("    <CalendarTrigger>\n");
                    if let Some(rep) = repetition {
                        write_repetition(&mut x, rep);
                    }
                    x.push_str(&format!(
                        "      <StartBoundary>{}</StartBoundary>\n",
                        xml_escape_text(start_boundary)
                    ));
                    x.push_str(&format!("      <Enabled>{enabled}</Enabled>\n"));
                    match schedule {
                        CalendarSchedule::Daily { days_interval } => {
                            x.push_str("      <ScheduleByDay>\n");
                            x.push_str(&format!(
                                "        <DaysInterval>{days_interval}</DaysInterval>\n"
                            ));
                            x.push_str("      </ScheduleByDay>\n");
                        }
                        CalendarSchedule::Weekly {
                            weeks_interval,
                            days_of_week,
                        } => {
                            x.push_str("      <ScheduleByWeek>\n");
                            x.push_str(&format!(
                                "        <WeeksInterval>{weeks_interval}</WeeksInterval>\n"
                            ));
                            x.push_str("        <DaysOfWeek>\n");
                            for day in days_of_week {
                                x.push_str(&format!("          <{day}/>\n"));
                            }
                            x.push_str("        </DaysOfWeek>\n");
                            x.push_str("      </ScheduleByWeek>\n");
                        }
                    }
                    x.push_str("    </CalendarTrigger>\n");
                }
                TaskTrigger::IdleTrigger { enabled } => {
                    x.push_str("    <IdleTrigger>\n");
                    x.push_str(&format!("      <Enabled>{enabled}</Enabled>\n"));
                    x.push_str("    </IdleTrigger>\n");
                }
                TaskTrigger::EventTrigger {
                    enabled,
                    subscription,
                } => {
                    x.push_str("    <EventTrigger>\n");
                    x.push_str(&format!("      <Enabled>{enabled}</Enabled>\n"));
                    x.push_str(&format!(
                        "      <Subscription>{}</Subscription>\n",
                        xml_escape_text(subscription)
                    ));
                    x.push_str("    </EventTrigger>\n");
                }
            }
        }
        x.push_str("  </Triggers>\n");

        // Principals
        if !self.principals.is_empty() {
            x.push_str("  <Principals>\n");
            for p in &self.principals {
                x.push_str(&format!("    <Principal id=\"{}\">\n", xml_escape_attr(&p.id)));
                if let Some(ref u) = p.user_id {
                    x.push_str(&format!("      <UserId>{}</UserId>\n", xml_escape_text(u)));
                }
                if let Some(ref g) = p.group_id {
                    x.push_str(&format!("      <GroupId>{}</GroupId>\n", xml_escape_text(g)));
                }
                if let Some(ref lt) = p.logon_type {
                    x.push_str(&format!(
                        "      <LogonType>{}</LogonType>\n",
                        xml_escape_text(lt)
                    ));
                }
                x.push_str(&format!(
                    "      <RunLevel>{}</RunLevel>\n",
                    p.run_level.as_xml()
                ));
                x.push_str("    </Principal>\n");
            }
            x.push_str("  </Principals>\n");
        }

        // Settings
        let s = &self.settings;
        x.push_str("  <Settings>\n");
        x.push_str(&format!(
            "    <MultipleInstancesPolicy>{}</MultipleInstancesPolicy>\n",
            xml_escape_text(&s.multiple_instances_policy)
        ));
        x.push_str(&format!(
            "    <DisallowStartIfOnBatteries>{}</DisallowStartIfOnBatteries>\n",
            s.disallow_start_if_on_batteries
        ));
        x.push_str(&format!(
            "    <StopIfGoingOnBatteries>{}</StopIfGoingOnBatteries>\n",
            s.stop_if_going_on_batteries
        ));
        x.push_str(&format!(
            "    <AllowHardTerminate>{}</AllowHardTerminate>\n",
            s.allow_hard_terminate
        ));
        x.push_str(&format!(
            "    <StartWhenAvailable>{}</StartWhenAvailable>\n",
            s.start_when_available
        ));
        x.push_str(&format!(
            "    <RunOnlyIfNetworkAvailable>{}</RunOnlyIfNetworkAvailable>\n",
            s.run_only_if_network_available
        ));
        x.push_str(&format!("    <Enabled>{}</Enabled>\n", s.enabled));
        x.push_str(&format!("    <Hidden>{}</Hidden>\n", s.hidden));
        x.push_str(&format!(
            "    <RunOnlyIfIdle>{}</RunOnlyIfIdle>\n",
            s.run_only_if_idle
        ));
        x.push_str(&format!("    <WakeToRun>{}</WakeToRun>\n", s.wake_to_run));
        x.push_str(&format!(
            "    <ExecutionTimeLimit>{}</ExecutionTimeLimit>\n",
            xml_escape_text(&s.execution_time_limit)
        ));
        x.push_str(&format!("    <Priority>{}</Priority>\n", s.priority));
        x.push_str("  </Settings>\n");

        // Actions
        if let Some(ref ctx) = self.actions_context {
            x.push_str(&format!(
                "  <Actions Context=\"{}\">\n",
                xml_escape_attr(ctx)
            ));
        } else {
            x.push_str("  <Actions>\n");
        }
        for act in &self.actions {
            match act {
                TaskAction::Exec {
                    id,
                    command,
                    arguments,
                    working_directory,
                } => {
                    if let Some(id_val) = id {
                        x.push_str(&format!("    <Exec id=\"{}\">\n", xml_escape_attr(id_val)));
                    } else {
                        x.push_str("    <Exec>\n");
                    }
                    x.push_str(&format!(
                        "      <Command>{}</Command>\n",
                        xml_escape_text(command)
                    ));
                    if let Some(arg) = arguments {
                        x.push_str(&format!(
                            "      <Arguments>{}</Arguments>\n",
                            xml_escape_text(arg)
                        ));
                    }
                    if let Some(wd) = working_directory {
                        x.push_str(&format!(
                            "      <WorkingDirectory>{}</WorkingDirectory>\n",
                            xml_escape_text(wd)
                        ));
                    }
                    x.push_str("    </Exec>\n");
                }
                TaskAction::ComHandler { id, class_id, data } => {
                    if let Some(id_val) = id {
                        x.push_str(&format!(
                            "    <ComHandler id=\"{}\">\n",
                            xml_escape_attr(id_val)
                        ));
                    } else {
                        x.push_str("    <ComHandler>\n");
                    }
                    x.push_str(&format!(
                        "      <ClassId>{}</ClassId>\n",
                        xml_escape_text(class_id)
                    ));
                    if let Some(d) = data {
                        x.push_str(&format!("      <Data>{}</Data>\n", xml_escape_text(d)));
                    }
                    x.push_str("    </ComHandler>\n");
                }
                TaskAction::ShowMessage { id, title, body } => {
                    if let Some(id_val) = id {
                        x.push_str(&format!(
                            "    <ShowMessage id=\"{}\">\n",
                            xml_escape_attr(id_val)
                        ));
                    } else {
                        x.push_str("    <ShowMessage>\n");
                    }
                    x.push_str(&format!("      <Title>{}</Title>\n", xml_escape_text(title)));
                    x.push_str(&format!("      <Body>{}</Body>\n", xml_escape_text(body)));
                    x.push_str("    </ShowMessage>\n");
                }
            }
        }
        x.push_str("  </Actions>\n");
        x.push_str("</Task>");
        x
    }

    /// Parse a Task Scheduler 2.0 XML document (`ITaskDefinition::put_XmlText`).
    pub fn from_xml(xml: &str) -> Result<Self, TaskSchdError> {
        let mut parser = XmlParser::new(xml);
        let root = parser.parse_element().map_err(TaskSchdError::XmlParse)?;
        if root.name != "Task" {
            return Err(TaskSchdError::XmlParse(format!(
                "expected root element <Task>, found <{}>",
                root.name
            )));
        }

        let mut def = TaskDefinition {
            version: root.attr("version").unwrap_or("1.2").to_string(),
            ..Default::default()
        };

        if let Some(ri) = root.child("RegistrationInfo") {
            def.registration_info = RegistrationInfo {
                date: ri.child_text("Date"),
                author: ri.child_text("Author"),
                description: ri.child_text("Description"),
                uri: ri.child_text("URI"),
                source: ri.child_text("Source"),
                version: ri.child_text("Version"),
            };
        }

        if let Some(trigs) = root.child("Triggers") {
            for t in &trigs.children {
                let enabled = t.child_bool("Enabled").unwrap_or(true);
                match t.name.as_str() {
                    "BootTrigger" => def.triggers.push(TaskTrigger::BootTrigger {
                        enabled,
                        delay: t.child_text("Delay"),
                        start_boundary: t.child_text("StartBoundary"),
                    }),
                    "LogonTrigger" => def.triggers.push(TaskTrigger::LogonTrigger {
                        enabled,
                        user_id: t.child_text("UserId"),
                        delay: t.child_text("Delay"),
                        start_boundary: t.child_text("StartBoundary"),
                    }),
                    "TimeTrigger" => def.triggers.push(TaskTrigger::TimeTrigger {
                        enabled,
                        start_boundary: t.child_text("StartBoundary").unwrap_or_default(),
                        end_boundary: t.child_text("EndBoundary"),
                        repetition: parse_repetition(t),
                    }),
                    "CalendarTrigger" => {
                        let schedule = if let Some(daily) = t.child("ScheduleByDay") {
                            let days_interval = daily
                                .child_text("DaysInterval")
                                .and_then(|s| s.parse().ok())
                                .unwrap_or(1);
                            CalendarSchedule::Daily { days_interval }
                        } else if let Some(weekly) = t.child("ScheduleByWeek") {
                            let weeks_interval = weekly
                                .child_text("WeeksInterval")
                                .and_then(|s| s.parse().ok())
                                .unwrap_or(1);
                            let days_of_week = weekly
                                .child("DaysOfWeek")
                                .map(|dow| dow.children.iter().map(|c| c.name.clone()).collect())
                                .unwrap_or_default();
                            CalendarSchedule::Weekly {
                                weeks_interval,
                                days_of_week,
                            }
                        } else {
                            CalendarSchedule::Daily { days_interval: 1 }
                        };
                        def.triggers.push(TaskTrigger::CalendarTrigger {
                            enabled,
                            start_boundary: t.child_text("StartBoundary").unwrap_or_default(),
                            schedule,
                            repetition: parse_repetition(t),
                        });
                    }
                    "IdleTrigger" => def.triggers.push(TaskTrigger::IdleTrigger { enabled }),
                    "EventTrigger" => def.triggers.push(TaskTrigger::EventTrigger {
                        enabled,
                        subscription: t.child_text("Subscription").unwrap_or_default(),
                    }),
                    _ => {}
                }
            }
        }

        if let Some(princs) = root.child("Principals") {
            for p in &princs.children {
                if p.name == "Principal" {
                    def.principals.push(TaskPrincipal {
                        id: p.attr("id").unwrap_or("Author").to_string(),
                        user_id: p.child_text("UserId"),
                        group_id: p.child_text("GroupId"),
                        logon_type: p.child_text("LogonType"),
                        run_level: p
                            .child_text("RunLevel")
                            .map(|s| RunLevel::from_xml(&s))
                            .unwrap_or(RunLevel::LeastPrivilege),
                    });
                }
            }
        }

        if let Some(s) = root.child("Settings") {
            if let Some(v) = s.child_text("MultipleInstancesPolicy") {
                def.settings.multiple_instances_policy = v;
            }
            if let Some(v) = s.child_bool("DisallowStartIfOnBatteries") {
                def.settings.disallow_start_if_on_batteries = v;
            }
            if let Some(v) = s.child_bool("StopIfGoingOnBatteries") {
                def.settings.stop_if_going_on_batteries = v;
            }
            if let Some(v) = s.child_bool("AllowHardTerminate") {
                def.settings.allow_hard_terminate = v;
            }
            if let Some(v) = s.child_bool("StartWhenAvailable") {
                def.settings.start_when_available = v;
            }
            if let Some(v) = s.child_bool("RunOnlyIfNetworkAvailable") {
                def.settings.run_only_if_network_available = v;
            }
            if let Some(v) = s.child_bool("Enabled") {
                def.settings.enabled = v;
            }
            if let Some(v) = s.child_bool("Hidden") {
                def.settings.hidden = v;
            }
            if let Some(v) = s.child_bool("RunOnlyIfIdle") {
                def.settings.run_only_if_idle = v;
            }
            if let Some(v) = s.child_bool("WakeToRun") {
                def.settings.wake_to_run = v;
            }
            if let Some(v) = s.child_text("ExecutionTimeLimit") {
                def.settings.execution_time_limit = v;
            }
            if let Some(v) = s.child_text("Priority").and_then(|n| n.parse().ok()) {
                def.settings.priority = v;
            }
        }

        if let Some(acts) = root.child("Actions") {
            def.actions_context = acts.attr("Context").map(str::to_string);
            for a in &acts.children {
                let id = a.attr("id").map(str::to_string);
                match a.name.as_str() {
                    "Exec" => def.actions.push(TaskAction::Exec {
                        id,
                        command: a.child_text("Command").unwrap_or_default(),
                        arguments: a.child_text("Arguments"),
                        working_directory: a.child_text("WorkingDirectory"),
                    }),
                    "ComHandler" => def.actions.push(TaskAction::ComHandler {
                        id,
                        class_id: a.child_text("ClassId").unwrap_or_default(),
                        data: a.child_text("Data"),
                    }),
                    "ShowMessage" => def.actions.push(TaskAction::ShowMessage {
                        id,
                        title: a.child_text("Title").unwrap_or_default(),
                        body: a.child_text("Body").unwrap_or_default(),
                    }),
                    _ => {}
                }
            }
        }

        Ok(def)
    }
}

fn write_repetition(out: &mut String, rep: &RepetitionPattern) {
    out.push_str("      <Repetition>\n");
    out.push_str(&format!(
        "        <Interval>{}</Interval>\n",
        xml_escape_text(&rep.interval)
    ));
    if let Some(ref dur) = rep.duration {
        out.push_str(&format!(
            "        <Duration>{}</Duration>\n",
            xml_escape_text(dur)
        ));
    }
    out.push_str(&format!(
        "        <StopAtDurationEnd>{}</StopAtDurationEnd>\n",
        rep.stop_at_duration_end
    ));
    out.push_str("      </Repetition>\n");
}

fn parse_repetition(node: &XmlNode) -> Option<RepetitionPattern> {
    let rep = node.child("Repetition")?;
    Some(RepetitionPattern {
        interval: rep.child_text("Interval").unwrap_or_default(),
        duration: rep.child_text("Duration"),
        stop_at_duration_end: rep.child_bool("StopAtDurationEnd").unwrap_or(false),
    })
}

/// Runtime state of an `IRegisteredTask`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskState {
    Unknown = 0,
    Disabled = 1,
    Queued = 2,
    Ready = 3,
    Running = 4,
}

/// Registered scheduled task (`IRegisteredTask`).
#[derive(Debug, Clone)]
pub struct RegisteredTask {
    pub name: String,
    pub path: String,
    pub state: TaskState,
    pub definition: TaskDefinition,
    pub last_run_time: Option<String>,
    pub last_task_result: u32,
    pub number_of_missed_runs: u32,
}

/// COM `ITaskService` wrapper managing task folders and registered XML tasks.
#[derive(Debug, Clone)]
pub struct TaskService {
    connected: bool,
    target_server: String,
    folders: BTreeMap<String, BTreeMap<String, RegisteredTask>>,
}

impl Default for TaskService {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskService {
    pub fn new() -> Self {
        let mut folders = BTreeMap::new();
        folders.insert("\\".to_string(), BTreeMap::new());
        Self {
            connected: false,
            target_server: "VIBEOS-PC".to_string(),
            folders,
        }
    }

    /// Equivalent to `ITaskService::Connect`.
    pub fn connect(&mut self, server: Option<&str>) {
        if let Some(s) = server {
            self.target_server = s.to_string();
        }
        self.connected = true;
    }

    pub fn is_connected(&self) -> bool {
        self.connected
    }

    pub fn target_server(&self) -> &str {
        &self.target_server
    }

    fn normalize_folder(path: &str) -> String {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed == "\\" {
            return "\\".to_string();
        }
        let mut out = if trimmed.starts_with('\\') {
            trimmed.to_string()
        } else {
            format!("\\{trimmed}")
        };
        while out.len() > 1 && out.ends_with('\\') {
            out.pop();
        }
        out
    }

    /// Equivalent to `ITaskFolder::CreateFolder`.
    pub fn create_folder(&mut self, path: &str) -> Result<String, TaskSchdError> {
        if !self.connected {
            return Err(TaskSchdError::NotConnected);
        }
        let norm = Self::normalize_folder(path);
        self.folders.entry(norm.clone()).or_default();
        Ok(norm)
    }

    /// Equivalent to `ITaskFolder::RegisterTaskDefinition`.
    pub fn register_task_definition(
        &mut self,
        folder: &str,
        name: &str,
        definition: TaskDefinition,
    ) -> Result<&RegisteredTask, TaskSchdError> {
        if !self.connected {
            return Err(TaskSchdError::NotConnected);
        }
        let norm = Self::normalize_folder(folder);
        let bucket = self
            .folders
            .get_mut(&norm)
            .ok_or_else(|| TaskSchdError::FolderNotFound(norm.clone()))?;
        let full_path = if norm == "\\" {
            format!("\\{name}")
        } else {
            format!("{norm}\\{name}")
        };
        let state = if definition.settings.enabled {
            TaskState::Ready
        } else {
            TaskState::Disabled
        };
        bucket.insert(
            name.to_string(),
            RegisteredTask {
                name: name.to_string(),
                path: full_path,
                state,
                definition,
                last_run_time: None,
                last_task_result: 0,
                number_of_missed_runs: 0,
            },
        );
        Ok(bucket.get(name).unwrap())
    }

    /// Equivalent to `ITaskFolder::RegisterTask` (register from XML string).
    pub fn register_task_xml(
        &mut self,
        folder: &str,
        name: &str,
        xml: &str,
    ) -> Result<&RegisteredTask, TaskSchdError> {
        let def = TaskDefinition::from_xml(xml)?;
        self.register_task_definition(folder, name, def)
    }

    /// Equivalent to `ITaskFolder::GetTask`.
    pub fn get_task(&self, folder: &str, name: &str) -> Result<&RegisteredTask, TaskSchdError> {
        if !self.connected {
            return Err(TaskSchdError::NotConnected);
        }
        let norm = Self::normalize_folder(folder);
        let bucket = self
            .folders
            .get(&norm)
            .ok_or_else(|| TaskSchdError::FolderNotFound(norm))?;
        bucket
            .get(name)
            .ok_or_else(|| TaskSchdError::TaskNotFound(name.to_string()))
    }

    /// Equivalent to `IRegisteredTask::Run`.
    pub fn run_task(
        &mut self,
        folder: &str,
        name: &str,
        run_timestamp: &str,
    ) -> Result<u32, TaskSchdError> {
        if !self.connected {
            return Err(TaskSchdError::NotConnected);
        }
        let norm = Self::normalize_folder(folder);
        let bucket = self
            .folders
            .get_mut(&norm)
            .ok_or_else(|| TaskSchdError::FolderNotFound(norm))?;
        let task = bucket
            .get_mut(name)
            .ok_or_else(|| TaskSchdError::TaskNotFound(name.to_string()))?;
        if task.state == TaskState::Disabled {
            return Err(TaskSchdError::InvalidDefinition(
                "cannot run disabled task".to_string(),
            ));
        }
        task.state = TaskState::Running;
        task.last_run_time = Some(run_timestamp.to_string());
        task.last_task_result = 0;
        task.state = TaskState::Ready;
        Ok(task.last_task_result)
    }

    /// Equivalent to `ITaskFolder::DeleteTask`.
    pub fn delete_task(&mut self, folder: &str, name: &str) -> Result<(), TaskSchdError> {
        if !self.connected {
            return Err(TaskSchdError::NotConnected);
        }
        let norm = Self::normalize_folder(folder);
        let bucket = self
            .folders
            .get_mut(&norm)
            .ok_or_else(|| TaskSchdError::FolderNotFound(norm))?;
        bucket
            .remove(name)
            .map(|_| ())
            .ok_or_else(|| TaskSchdError::TaskNotFound(name.to_string()))
    }

    /// List task names inside a folder.
    pub fn list_tasks(&self, folder: &str) -> Result<Vec<&str>, TaskSchdError> {
        if !self.connected {
            return Err(TaskSchdError::NotConnected);
        }
        let norm = Self::normalize_folder(folder);
        let bucket = self
            .folders
            .get(&norm)
            .ok_or_else(|| TaskSchdError::FolderNotFound(norm))?;
        Ok(bucket.keys().map(String::as_str).collect())
    }
}

// ============================================================================
// `wevtapi.dll`: Windows Event Log `EventRecord` & `EvtRender` XML Renderer
// ============================================================================

/// Error returned by `wevtapi.dll` operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WevtError {
    ChannelNotFound(String),
    InvalidQuery(String),
    InvalidHandle,
    NoMoreItems,
}

impl fmt::Display for WevtError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ChannelNotFound(ch) => write!(f, "event channel not found: {ch}"),
            Self::InvalidQuery(q) => write!(f, "invalid event query: {q}"),
            Self::InvalidHandle => write!(f, "ERROR_INVALID_HANDLE"),
            Self::NoMoreItems => write!(f, "ERROR_NO_MORE_ITEMS"),
        }
    }
}

/// Standard Windows Event Log severity level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum EventLevel {
    LogAlways = 0,
    Critical = 1,
    Error = 2,
    Warning = 3,
    Informational = 4,
    Verbose = 5,
}

impl EventLevel {
    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::LogAlways => "LogAlways",
            Self::Critical => "Critical",
            Self::Error => "Error",
            Self::Warning => "Warning",
            Self::Informational => "Information",
            Self::Verbose => "Verbose",
        }
    }
}

/// `<Provider Name="..." Guid="..." EventSourceName="..."/>` metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventProvider {
    pub name: String,
    pub guid: Option<String>,
    pub event_source_name: Option<String>,
}

/// `<Correlation ActivityID="..." RelatedActivityID="..."/>`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EventCorrelation {
    pub activity_id: Option<String>,
    pub related_activity_id: Option<String>,
}

/// `<Execution ProcessID="..." ThreadID="..."/>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventExecution {
    pub process_id: u32,
    pub thread_id: u32,
}

/// Single `<Data Name="...">value</Data>` element inside `<EventData>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventDataItem {
    pub name: Option<String>,
    pub value: String,
}

/// Optional `<RenderingInfo Culture="...">` block.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderingInfo {
    pub culture: String,
    pub message: String,
    pub level: Option<String>,
    pub task: Option<String>,
    pub opcode: Option<String>,
    pub channel: Option<String>,
    pub provider: Option<String>,
}

/// Structured Windows Event Log record (`EVT_HANDLE` target).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRecord {
    pub provider: EventProvider,
    pub event_id: u32,
    pub qualifiers: Option<u16>,
    pub version: u8,
    pub level: EventLevel,
    pub task: u16,
    pub opcode: u8,
    pub keywords: u64,
    pub time_created_system_time: String,
    pub event_record_id: u64,
    pub correlation: Option<EventCorrelation>,
    pub execution: Option<EventExecution>,
    pub channel: String,
    pub computer: String,
    pub security_user_id: Option<String>,
    pub event_data: Vec<EventDataItem>,
    pub user_data_xml: Option<String>,
    pub rendering_info: Option<RenderingInfo>,
}

/// `EVT_RENDER_FLAGS` passed to [`evt_render`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvtRenderFlag {
    /// `EvtRenderEventValues` (0): render property values.
    EventValues = 0,
    /// `EvtRenderEventXml` (1): render exact Windows Event Log XML.
    EventXml = 1,
    /// `EvtRenderBookmark` (2): render a `<BookmarkList>` XML bookmark.
    Bookmark = 2,
}

/// Equivalent to `wevtapi!EvtRender`.
///
/// For [`EvtRenderFlag::EventXml`], renders an exact Windows Event Log XML
/// document rooted at `<Event xmlns="http://schemas.microsoft.com/win/2004/08/events/event">`.
pub fn evt_render(record: &EventRecord, flags: EvtRenderFlag) -> Result<String, WevtError> {
    match flags {
        EvtRenderFlag::EventXml => Ok(render_event_xml(record)),
        EvtRenderFlag::EventValues => {
            let pairs = evt_render_values(record);
            let mut out = String::new();
            for (k, v) in pairs {
                out.push_str(&k);
                out.push('=');
                out.push_str(&v);
                out.push('\n');
            }
            Ok(out)
        }
        EvtRenderFlag::Bookmark => Ok(format!(
            "<BookmarkList><Bookmark Channel=\"{}\" RecordId=\"{}\" IsCurrent=\"true\"/></BookmarkList>",
            xml_escape_attr(&record.channel),
            record.event_record_id
        )),
    }
}

/// Extract structured `(name, value)` pairs for `EvtRenderEventValues`.
pub fn evt_render_values(record: &EventRecord) -> Vec<(String, String)> {
    let mut vals = vec![
        ("ProviderName".to_string(), record.provider.name.clone()),
        ("EventID".to_string(), record.event_id.to_string()),
        ("Version".to_string(), record.version.to_string()),
        ("Level".to_string(), record.level.as_u8().to_string()),
        ("Task".to_string(), record.task.to_string()),
        ("Opcode".to_string(), record.opcode.to_string()),
        ("Keywords".to_string(), format!("0x{:x}", record.keywords)),
        (
            "TimeCreated".to_string(),
            record.time_created_system_time.clone(),
        ),
        (
            "EventRecordID".to_string(),
            record.event_record_id.to_string(),
        ),
        ("Channel".to_string(), record.channel.clone()),
        ("Computer".to_string(), record.computer.clone()),
    ];
    for (idx, item) in record.event_data.iter().enumerate() {
        let key = item
            .name
            .clone()
            .unwrap_or_else(|| format!("Data[{idx}]"));
        vals.push((key, item.value.clone()));
    }
    vals
}

fn render_event_xml(r: &EventRecord) -> String {
    let mut x = String::with_capacity(512);
    x.push_str(&format!("<Event xmlns=\"{EVENT_XML_NS}\">"));
    x.push_str("<System>");

    // Provider
    x.push_str(&format!(
        "<Provider Name=\"{}\"",
        xml_escape_attr(&r.provider.name)
    ));
    if let Some(ref guid) = r.provider.guid {
        x.push_str(&format!(" Guid=\"{}\"", xml_escape_attr(guid)));
    }
    if let Some(ref src) = r.provider.event_source_name {
        x.push_str(&format!(" EventSourceName=\"{}\"", xml_escape_attr(src)));
    }
    x.push_str("/>");

    // EventID
    if let Some(q) = r.qualifiers {
        x.push_str(&format!(
            "<EventID Qualifiers=\"{q}\">{}</EventID>",
            r.event_id
        ));
    } else {
        x.push_str(&format!("<EventID>{}</EventID>", r.event_id));
    }

    x.push_str(&format!("<Version>{}</Version>", r.version));
    x.push_str(&format!("<Level>{}</Level>", r.level.as_u8()));
    x.push_str(&format!("<Task>{}</Task>", r.task));
    x.push_str(&format!("<Opcode>{}</Opcode>", r.opcode));
    x.push_str(&format!("<Keywords>0x{:x}</Keywords>", r.keywords));
    x.push_str(&format!(
        "<TimeCreated SystemTime=\"{}\"/>",
        xml_escape_attr(&r.time_created_system_time)
    ));
    x.push_str(&format!(
        "<EventRecordID>{}</EventRecordID>",
        r.event_record_id
    ));

    // Correlation
    if let Some(ref corr) = r.correlation {
        x.push_str("<Correlation");
        if let Some(ref act) = corr.activity_id {
            x.push_str(&format!(" ActivityID=\"{}\"", xml_escape_attr(act)));
        }
        if let Some(ref rel) = corr.related_activity_id {
            x.push_str(&format!(" RelatedActivityID=\"{}\"", xml_escape_attr(rel)));
        }
        x.push_str("/>");
    } else {
        x.push_str("<Correlation/>");
    }

    // Execution
    if let Some(exec) = r.execution {
        x.push_str(&format!(
            "<Execution ProcessID=\"{}\" ThreadID=\"{}\"/>",
            exec.process_id, exec.thread_id
        ));
    }

    x.push_str(&format!("<Channel>{}</Channel>", xml_escape_text(&r.channel)));
    x.push_str(&format!(
        "<Computer>{}</Computer>",
        xml_escape_text(&r.computer)
    ));

    // Security
    if let Some(ref sid) = r.security_user_id {
        x.push_str(&format!("<Security UserID=\"{}\"/>", xml_escape_attr(sid)));
    } else {
        x.push_str("<Security/>");
    }

    x.push_str("</System>");

    // EventData or UserData
    if !r.event_data.is_empty() {
        x.push_str("<EventData>");
        for item in &r.event_data {
            if let Some(ref name) = item.name {
                x.push_str(&format!(
                    "<Data Name=\"{}\">{}</Data>",
                    xml_escape_attr(name),
                    xml_escape_text(&item.value)
                ));
            } else {
                x.push_str(&format!("<Data>{}</Data>", xml_escape_text(&item.value)));
            }
        }
        x.push_str("</EventData>");
    } else if let Some(ref ud) = r.user_data_xml {
        x.push_str("<UserData>");
        x.push_str(ud);
        x.push_str("</UserData>");
    } else {
        x.push_str("<EventData/>");
    }

    // Optional RenderingInfo
    if let Some(ref ri) = r.rendering_info {
        x.push_str(&format!(
            "<RenderingInfo Culture=\"{}\">",
            xml_escape_attr(&ri.culture)
        ));
        x.push_str(&format!("<Message>{}</Message>", xml_escape_text(&ri.message)));
        if let Some(ref lvl) = ri.level {
            x.push_str(&format!("<Level>{}</Level>", xml_escape_text(lvl)));
        }
        if let Some(ref task) = ri.task {
            x.push_str(&format!("<Task>{}</Task>", xml_escape_text(task)));
        }
        if let Some(ref op) = ri.opcode {
            x.push_str(&format!("<Opcode>{}</Opcode>", xml_escape_text(op)));
        }
        if let Some(ref ch) = ri.channel {
            x.push_str(&format!("<Channel>{}</Channel>", xml_escape_text(ch)));
        }
        if let Some(ref prov) = ri.provider {
            x.push_str(&format!("<Provider>{}</Provider>", xml_escape_text(prov)));
        }
        x.push_str("</RenderingInfo>");
    }

    x.push_str("</Event>");
    x
}

/// Active query cursor returned by [`WevtApi::evt_query`].
#[derive(Debug, Clone)]
pub struct EvtQueryHandle {
    records: Vec<EventRecord>,
    cursor: usize,
}

impl EvtQueryHandle {
    /// Equivalent to `wevtapi!EvtNext`.
    pub fn evt_next(&mut self, max_count: usize) -> Vec<EventRecord> {
        let end = (self.cursor + max_count).min(self.records.len());
        let slice = self.records[self.cursor..end].to_vec();
        self.cursor = end;
        slice
    }
}

/// In-memory `wevtapi.dll` channel log store with XPath filtering and XML export.
#[derive(Debug, Clone)]
pub struct WevtApi {
    channels: BTreeMap<String, Vec<EventRecord>>,
    next_record_id: u64,
}

impl Default for WevtApi {
    fn default() -> Self {
        Self::new()
    }
}

impl WevtApi {
    pub fn new() -> Self {
        let mut channels = BTreeMap::new();
        for ch in [
            "Application",
            "System",
            "Security",
            "Microsoft-Windows-TaskScheduler/Operational",
        ] {
            channels.insert(ch.to_string(), Vec::new());
        }
        Self {
            channels,
            next_record_id: 1,
        }
    }

    /// Write an event into its channel, automatically assigning `event_record_id` if 0.
    pub fn write_event(&mut self, mut record: EventRecord) -> u64 {
        if record.event_record_id == 0 {
            record.event_record_id = self.next_record_id;
            self.next_record_id += 1;
        } else if record.event_record_id >= self.next_record_id {
            self.next_record_id = record.event_record_id + 1;
        }
        let id = record.event_record_id;
        self.channels
            .entry(record.channel.clone())
            .or_default()
            .push(record);
        id
    }

    /// Equivalent to `wevtapi!EvtQuery`.
    ///
    /// Supports `*`, `*[System[(Level=N)]]`, `*[System[(Level<=N)]]`,
    /// `*[System[(EventID=N)]]`, and `*[System[Provider[@Name='...']]]`.
    pub fn evt_query(&self, channel: &str, query: &str) -> Result<EvtQueryHandle, WevtError> {
        let list = self
            .channels
            .get(channel)
            .ok_or_else(|| WevtError::ChannelNotFound(channel.to_string()))?;
        let q = query.trim();
        let matched: Vec<EventRecord> = list
            .iter()
            .filter(|rec| matches_xpath(rec, q))
            .cloned()
            .collect();
        Ok(EvtQueryHandle {
            records: matched,
            cursor: 0,
        })
    }

    /// Export all events in a channel as `<Events>...</Events>` XML.
    pub fn evt_export_log_xml(&self, channel: &str) -> Result<String, WevtError> {
        let list = self
            .channels
            .get(channel)
            .ok_or_else(|| WevtError::ChannelNotFound(channel.to_string()))?;
        let mut out = String::from("<Events>\n");
        for rec in list {
            out.push_str("  ");
            out.push_str(&evt_render(rec, EvtRenderFlag::EventXml)?);
            out.push('\n');
        }
        out.push_str("</Events>");
        Ok(out)
    }
}

fn matches_xpath(rec: &EventRecord, query: &str) -> bool {
    if query.is_empty() || query == "*" {
        return true;
    }
    if let Some(pos) = query.find("Provider[@Name='") {
        let rest = &query[pos + 16..];
        if let Some(end) = rest.find('\'') {
            if rec.provider.name != &rest[..end] {
                return false;
            }
        }
    }
    if let Some(pos) = query.find("EventID=") {
        let rest = &query[pos + 8..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(id) = digits.parse::<u32>() {
            if rec.event_id != id {
                return false;
            }
        }
    }
    if let Some(pos) = query.find("Level<=") {
        let rest = &query[pos + 7..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(lvl) = digits.parse::<u8>() {
            if rec.level.as_u8() > lvl {
                return false;
            }
        }
    } else if let Some(pos) = query.find("Level=") {
        let rest = &query[pos + 6..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(lvl) = digits.parse::<u8>() {
            if rec.level.as_u8() != lvl {
                return false;
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn taskschd_xml_roundtrip_and_service() {
        let mut def = TaskDefinition::default();
        def.registration_info.author = Some("VIBEOS\\vida".to_string());
        def.registration_info.description = Some("Update & verify cache".to_string());
        def.triggers.push(TaskTrigger::TimeTrigger {
            enabled: true,
            start_boundary: "2026-12-12T08:00:00Z".to_string(),
            end_boundary: None,
            repetition: Some(RepetitionPattern {
                interval: "PT1H".to_string(),
                duration: Some("P1D".to_string()),
                stop_at_duration_end: false,
            }),
        });
        def.triggers.push(TaskTrigger::LogonTrigger {
            enabled: true,
            user_id: Some("VIBEOS\\vida".to_string()),
            delay: Some("PT30S".to_string()),
            start_boundary: None,
        });
        def.principals.push(TaskPrincipal {
            id: "Author".to_string(),
            user_id: Some("S-1-5-18".to_string()),
            group_id: None,
            logon_type: Some("ServiceAccount".to_string()),
            run_level: RunLevel::HighestAvailable,
        });
        def.actions.push(TaskAction::Exec {
            id: Some("RunUpdater".to_string()),
            command: "C:\\Windows\\System32\\cmd.exe".to_string(),
            arguments: Some("/c echo \"ok\" & exit 0".to_string()),
            working_directory: Some("C:\\Windows\\Temp".to_string()),
        });

        let xml = def.to_xml();
        assert!(xml.contains("<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">"));
        assert!(xml.contains("<Triggers>"));
        assert!(xml.contains("<Actions Context=\"Author\">"));

        let parsed = TaskDefinition::from_xml(&xml).unwrap();
        assert_eq!(parsed, def);

        let mut svc = TaskService::new();
        svc.connect(Some("VIBEOS-PC"));
        svc.create_folder("\\vibeOS").unwrap();
        svc.register_task_xml("\\vibeOS", "CacheSync", &xml).unwrap();
        assert_eq!(svc.list_tasks("\\vibeOS").unwrap(), vec!["CacheSync"]);
        assert_eq!(
            svc.run_task("\\vibeOS", "CacheSync", "2026-12-12T08:00:01Z")
                .unwrap(),
            0
        );
        let task = svc.get_task("\\vibeOS", "CacheSync").unwrap();
        assert_eq!(task.last_run_time.as_deref(), Some("2026-12-12T08:00:01Z"));
    }

    #[test]
    fn wevtapi_evt_render_exact_windows_xml_and_query() {
        let mut wevt = WevtApi::new();
        let rec = EventRecord {
            provider: EventProvider {
                name: "MsiInstaller".to_string(),
                guid: Some("{78395220-2177-4027-9040-123456789ABC}".to_string()),
                event_source_name: Some("MsiInstaller".to_string()),
            },
            event_id: 1033,
            qualifiers: Some(0),
            version: 0,
            level: EventLevel::Informational,
            task: 0,
            opcode: 0,
            keywords: 0x8000_0000_0000_00,
            time_created_system_time: "2026-12-12T21:00:00.0000000Z".to_string(),
            event_record_id: 0,
            correlation: None,
            execution: Some(EventExecution {
                process_id: 404,
                thread_id: 808,
            }),
            channel: "Application".to_string(),
            computer: "VIBEOS-PC".to_string(),
            security_user_id: Some("S-1-5-18".to_string()),
            event_data: vec![
                EventDataItem {
                    name: Some("Product".to_string()),
                    value: "vibeOS SDK".to_string(),
                },
                EventDataItem {
                    name: Some("Status".to_string()),
                    value: "0".to_string(),
                },
            ],
            user_data_xml: None,
            rendering_info: None,
        };

        let id = wevt.write_event(rec);
        assert_eq!(id, 1);

        let mut q = wevt
            .evt_query(
                "Application",
                "*[System[Provider[@Name='MsiInstaller'] and (EventID=1033)]]",
            )
            .unwrap();
        let fetched = q.evt_next(10);
        assert_eq!(fetched.len(), 1);

        let xml = evt_render(&fetched[0], EvtRenderFlag::EventXml).unwrap();
        assert!(xml.starts_with(
            "<Event xmlns=\"http://schemas.microsoft.com/win/2004/08/events/event\"><System>"
        ));
        assert!(xml.contains("<EventID Qualifiers=\"0\">1033</EventID>"));
        assert!(xml.contains("<Execution ProcessID=\"404\" ThreadID=\"808\"/>"));
        assert!(xml.contains("<Data Name=\"Product\">vibeOS SDK</Data>"));
        assert!(xml.ends_with("</Event>"));
    }
}
