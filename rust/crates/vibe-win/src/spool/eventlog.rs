//! Windows Event Log Service (`EventLog` / `wevtapi.dll`).
//!
//! Provides bounded ring-buffer channels (`System`, `Application`, `Security`, `Setup`),
//! monotonic record IDs, source registration, sequential/seek/forward/backward reading,
//! XPath-lite channel filtering, and compact binary `.evt` (`EVENTLOGRECORD`) serialization.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;

// ---------------------------------------------------------------------------
// Win32 Event Log Constants
// ---------------------------------------------------------------------------

pub const EVENTLOG_SEQUENTIAL_READ: u32 = 0x0001;
pub const EVENTLOG_SEEK_READ: u32 = 0x0002;
pub const EVENTLOG_FORWARDS_READ: u32 = 0x0004;
pub const EVENTLOG_BACKWARDS_READ: u32 = 0x0008;

pub const EVENTLOG_SUCCESS: u16 = 0x0000;
pub const EVENTLOG_ERROR_TYPE: u16 = 0x0001;
pub const EVENTLOG_WARNING_TYPE: u16 = 0x0002;
pub const EVENTLOG_INFORMATION_TYPE: u16 = 0x0004;
pub const EVENTLOG_AUDIT_SUCCESS: u16 = 0x0008;
pub const EVENTLOG_AUDIT_FAILURE: u16 = 0x0010;

/// Little-endian ASCII `"LfLe"` signature used in Windows `.evt` headers and records.
pub const EVT_SIGNATURE: u32 = 0x654C_664C;

/// Fixed size of the `EVENTLOGRECORD` header (before variable strings and data).
pub const EVT_RECORD_FIXED_SIZE: usize = 56;

/// Default maximum number of records retained per channel ring buffer.
pub const DEFAULT_CHANNEL_CAPACITY: usize = 1024;

// ---------------------------------------------------------------------------
// Error Type
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventLogError {
    InvalidHandle,
    ChannelNotFound(String),
    InvalidParameter(String),
    InvalidQuery(String),
    CorruptEvtRecord(String),
    RecordNotFound(u32),
}

impl EventLogError {
    pub const fn to_win32_error(&self) -> u32 {
        match self {
            Self::InvalidHandle => 6,         // ERROR_INVALID_HANDLE
            Self::ChannelNotFound(_) => 15007, // ERROR_EVT_CHANNEL_NOT_FOUND
            Self::InvalidParameter(_) => 87,  // ERROR_INVALID_PARAMETER
            Self::InvalidQuery(_) => 15001,   // ERROR_EVT_INVALID_QUERY
            Self::CorruptEvtRecord(_) => 1500, // ERROR_EVENTLOG_FILE_CORRUPT
            Self::RecordNotFound(_) => 38,    // ERROR_HANDLE_EOF
        }
    }
}

impl fmt::Display for EventLogError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidHandle => write!(f, "invalid event log handle"),
            Self::ChannelNotFound(c) => write!(f, "event log channel not found: {c}"),
            Self::InvalidParameter(m) => write!(f, "invalid parameter: {m}"),
            Self::InvalidQuery(q) => write!(f, "invalid XPath query: {q}"),
            Self::CorruptEvtRecord(m) => write!(f, "corrupt .evt record: {m}"),
            Self::RecordNotFound(id) => write!(f, "event record not found: {id}"),
        }
    }
}

impl std::error::Error for EventLogError {}

pub type EventLogResult<T> = Result<T, EventLogError>;

// ---------------------------------------------------------------------------
// Channels, Levels, Handles, and Records
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum EventChannel {
    System,
    Application,
    Security,
    Setup,
    Custom(String),
}

impl EventChannel {
    pub fn as_str(&self) -> &str {
        match self {
            Self::System => "System",
            Self::Application => "Application",
            Self::Security => "Security",
            Self::Setup => "Setup",
            Self::Custom(s) => s.as_str(),
        }
    }

    pub fn from_name(name: &str) -> Self {
        match name.to_ascii_lowercase().as_str() {
            "system" => Self::System,
            "application" => Self::Application,
            "security" => Self::Security,
            "setup" => Self::Setup,
            _ => Self::Custom(name.to_string()),
        }
    }
}

/// Unified Windows Event Log severity / audit level (covers both legacy `EventType` and `wevtapi` `Level`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum EventLevel {
    Critical,
    Error,
    Warning,
    Information,
    AuditSuccess,
    AuditFailure,
}

impl EventLevel {
    /// Numeric `wevtapi` level (1=Critical, 2=Error, 3=Warning, 4=Information, 0=Audit/LogAlways).
    pub const fn wevt_level(self) -> u8 {
        match self {
            Self::Critical => 1,
            Self::Error => 2,
            Self::Warning => 3,
            Self::Information => 4,
            Self::AuditSuccess | Self::AuditFailure => 0,
        }
    }

    /// Legacy `EVENTLOG_*_TYPE` bitfield used in `EVENTLOGRECORD.EventType`.
    pub const fn to_evt_type(self) -> u16 {
        match self {
            Self::Critical | Self::Error => EVENTLOG_ERROR_TYPE,
            Self::Warning => EVENTLOG_WARNING_TYPE,
            Self::Information => EVENTLOG_INFORMATION_TYPE,
            Self::AuditSuccess => EVENTLOG_AUDIT_SUCCESS,
            Self::AuditFailure => EVENTLOG_AUDIT_FAILURE,
        }
    }

    /// Maps a legacy `EVENTLOG_*_TYPE` and optional reserved critical marker back to `EventLevel`.
    pub const fn from_evt_type(event_type: u16, reserved_flags: u16) -> Self {
        match event_type {
            EVENTLOG_ERROR_TYPE => {
                if reserved_flags == 1 {
                    Self::Critical
                } else {
                    Self::Error
                }
            }
            EVENTLOG_WARNING_TYPE => Self::Warning,
            EVENTLOG_AUDIT_SUCCESS => Self::AuditSuccess,
            EVENTLOG_AUDIT_FAILURE => Self::AuditFailure,
            _ => Self::Information,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Critical => "Critical",
            Self::Error => "Error",
            Self::Warning => "Warning",
            Self::Information => "Information",
            Self::AuditSuccess => "AuditSuccess",
            Self::AuditFailure => "AuditFailure",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EventSourceHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct EventLogHandle(pub u32);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventRecord {
    pub record_number: u32,
    pub time_generated: u32,
    pub time_written: u32,
    pub event_id: u32,
    pub level: EventLevel,
    pub category: u16,
    pub channel: String,
    pub source: String,
    pub computer_name: String,
    pub user_sid: Option<String>,
    pub strings: Vec<String>,
    pub data: Vec<u8>,
}

impl EventRecord {
    /// Serializes this record into a compact Windows binary `.evt` `EVENTLOGRECORD`.
    ///
    /// Layout:
    /// - 56-byte fixed header (`Length`, `Reserved=0x654C664C`, `RecordNumber`, `TimeGenerated`,
    ///   `TimeWritten`, `EventID`, `EventType`, `NumStrings`, `EventCategory`, `ReservedFlags`,
    ///   `ClosingRecordNumber`, `StringOffset`, `UserSidLength`, `UserSidOffset`, `DataLength`,
    ///   `DataOffset`)
    /// - UTF-16LE NUL-terminated `SourceName`
    /// - UTF-16LE NUL-terminated `ComputerName`
    /// - Optional UTF-8 `UserSid` bytes (4-byte aligned)
    /// - Concatenated UTF-16LE NUL-terminated `Strings`
    /// - Raw binary `Data`
    /// - Zero-padding to 4-byte boundary + trailing `Length` (`u32`)
    pub fn to_evt_bytes(&self) -> Vec<u8> {
        let source_w = encode_utf16le_nul(&self.source);
        let computer_w = encode_utf16le_nul(&self.computer_name);
        let sid_bytes = self
            .user_sid
            .as_deref()
            .map(|s| s.as_bytes().to_vec())
            .unwrap_or_default();

        let mut strings_w = Vec::new();
        for s in &self.strings {
            strings_w.extend_from_slice(&encode_utf16le_nul(s));
        }

        let mut body = Vec::new();
        body.extend_from_slice(&source_w);
        body.extend_from_slice(&computer_w);
        // Align UserSid offset to 4 bytes
        while (EVT_RECORD_FIXED_SIZE + body.len()) % 4 != 0 {
            body.push(0);
        }
        let user_sid_offset = (EVT_RECORD_FIXED_SIZE + body.len()) as u32;
        let user_sid_len = sid_bytes.len() as u32;
        body.extend_from_slice(&sid_bytes);

        let string_offset = (EVT_RECORD_FIXED_SIZE + body.len()) as u32;
        body.extend_from_slice(&strings_w);

        let data_offset = (EVT_RECORD_FIXED_SIZE + body.len()) as u32;
        let data_len = self.data.len() as u32;
        body.extend_from_slice(&self.data);

        // Align before trailing Length field
        while (EVT_RECORD_FIXED_SIZE + body.len()) % 4 != 0 {
            body.push(0);
        }

        let total_length = (EVT_RECORD_FIXED_SIZE + body.len() + 4) as u32;
        let reserved_flags: u16 = if self.level == EventLevel::Critical {
            1
        } else {
            0
        };

        let mut out = Vec::with_capacity(total_length as usize);
        out.extend_from_slice(&total_length.to_le_bytes());
        out.extend_from_slice(&EVT_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&self.record_number.to_le_bytes());
        out.extend_from_slice(&self.time_generated.to_le_bytes());
        out.extend_from_slice(&self.time_written.to_le_bytes());
        out.extend_from_slice(&self.event_id.to_le_bytes());
        out.extend_from_slice(&self.level.to_evt_type().to_le_bytes());
        out.extend_from_slice(&(self.strings.len() as u16).to_le_bytes());
        out.extend_from_slice(&self.category.to_le_bytes());
        out.extend_from_slice(&reserved_flags.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // ClosingRecordNumber
        out.extend_from_slice(&string_offset.to_le_bytes());
        out.extend_from_slice(&user_sid_len.to_le_bytes());
        out.extend_from_slice(&user_sid_offset.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&data_offset.to_le_bytes());
        out.extend_from_slice(&body);
        out.extend_from_slice(&total_length.to_le_bytes());
        out
    }

    /// Parses a binary `.evt` `EVENTLOGRECORD` back into an `EventRecord`.
    pub fn from_evt_bytes(bytes: &[u8], channel: impl Into<String>) -> EventLogResult<Self> {
        if bytes.len() < EVT_RECORD_FIXED_SIZE + 4 {
            return Err(EventLogError::CorruptEvtRecord(
                "record shorter than minimum header".to_string(),
            ));
        }
        let length = read_u32_le(bytes, 0) as usize;
        if length > bytes.len() || length < EVT_RECORD_FIXED_SIZE + 4 {
            return Err(EventLogError::CorruptEvtRecord(format!(
                "invalid record length {length} (slice len {})",
                bytes.len()
            )));
        }
        let sig = read_u32_le(bytes, 4);
        if sig != EVT_SIGNATURE {
            return Err(EventLogError::CorruptEvtRecord(format!(
                "bad signature 0x{sig:08X}"
            )));
        }
        let trailing_length = read_u32_le(bytes, length - 4) as usize;
        if trailing_length != length {
            return Err(EventLogError::CorruptEvtRecord(format!(
                "mismatched trailing length {trailing_length} != {length}"
            )));
        }

        let record_number = read_u32_le(bytes, 8);
        let time_generated = read_u32_le(bytes, 12);
        let time_written = read_u32_le(bytes, 16);
        let event_id = read_u32_le(bytes, 20);
        let event_type = read_u16_le(bytes, 24);
        let num_strings = read_u16_le(bytes, 26) as usize;
        let category = read_u16_le(bytes, 28);
        let reserved_flags = read_u16_le(bytes, 30);
        let string_offset = read_u32_le(bytes, 36) as usize;
        let user_sid_len = read_u32_le(bytes, 40) as usize;
        let user_sid_offset = read_u32_le(bytes, 44) as usize;
        let data_len = read_u32_le(bytes, 48) as usize;
        let data_offset = read_u32_le(bytes, 52) as usize;

        let rec = &bytes[..length - 4];
        let (source, next_pos) = decode_utf16le_nul(rec, EVT_RECORD_FIXED_SIZE)?;
        let (computer_name, _) = decode_utf16le_nul(rec, next_pos)?;

        let user_sid = if user_sid_len > 0 {
            if user_sid_offset + user_sid_len > rec.len() {
                return Err(EventLogError::CorruptEvtRecord(
                    "UserSid out of bounds".to_string(),
                ));
            }
            Some(
                String::from_utf8_lossy(&rec[user_sid_offset..user_sid_offset + user_sid_len])
                    .into_owned(),
            )
        } else {
            None
        };

        let mut strings = Vec::with_capacity(num_strings);
        let mut cursor = string_offset;
        for _ in 0..num_strings {
            let (s, next) = decode_utf16le_nul(rec, cursor)?;
            strings.push(s);
            cursor = next;
        }

        let data = if data_len > 0 {
            if data_offset + data_len > rec.len() {
                return Err(EventLogError::CorruptEvtRecord(
                    "Data out of bounds".to_string(),
                ));
            }
            rec[data_offset..data_offset + data_len].to_vec()
        } else {
            Vec::new()
        };

        Ok(Self {
            record_number,
            time_generated,
            time_written,
            event_id,
            level: EventLevel::from_evt_type(event_type, reserved_flags),
            category,
            channel: channel.into(),
            source,
            computer_name,
            user_sid,
            strings,
            data,
        })
    }
}

// ---------------------------------------------------------------------------
// Channel Ring Buffer and Service State
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ChannelRing {
    name: String,
    capacity: usize,
    next_record_number: u32,
    records: VecDeque<EventRecord>,
}

impl ChannelRing {
    fn new(name: impl Into<String>, capacity: usize) -> Self {
        Self {
            name: name.into(),
            capacity: capacity.max(1),
            next_record_number: 1,
            records: VecDeque::new(),
        }
    }

    fn push(&mut self, mut record: EventRecord) -> u32 {
        let id = self.next_record_number;
        self.next_record_number = self.next_record_number.wrapping_add(1).max(1);
        record.record_number = id;
        record.channel = self.name.clone();
        if self.records.len() >= self.capacity {
            self.records.pop_front();
        }
        self.records.push_back(record);
        id
    }

    fn clear(&mut self) {
        self.records.clear();
    }

    fn oldest_record_number(&self) -> Option<u32> {
        self.records.front().map(|r| r.record_number)
    }

    fn newest_record_number(&self) -> Option<u32> {
        self.records.back().map(|r| r.record_number)
    }
}

#[derive(Debug, Clone)]
struct RegisteredSource {
    channel: String,
    source_name: String,
}

#[derive(Debug, Clone)]
struct OpenLogCursor {
    channel: String,
    /// Next record number to read for sequential reads (`None` = start from oldest/newest depending on direction).
    next_record_number: Option<u32>,
    exhausted: bool,
}

/// Windows Event Log Service (`EventLog` / `wevtapi.dll`).
#[derive(Debug, Clone)]
pub struct EventLogService {
    computer_name: String,
    default_capacity: usize,
    channels: BTreeMap<String, ChannelRing>,
    sources: BTreeMap<u32, RegisteredSource>,
    open_logs: BTreeMap<u32, OpenLogCursor>,
    next_source_handle: u32,
    next_log_handle: u32,
}

impl Default for EventLogService {
    fn default() -> Self {
        Self::new("VIBEOS-PC")
    }
}

impl EventLogService {
    /// Creates an Event Log service with the four standard channels (`System`, `Application`, `Security`, `Setup`).
    pub fn new(computer_name: impl Into<String>) -> Self {
        Self::with_capacity(computer_name, DEFAULT_CHANNEL_CAPACITY)
    }

    /// Creates an Event Log service with a custom per-channel ring-buffer capacity.
    pub fn with_capacity(computer_name: impl Into<String>, capacity: usize) -> Self {
        let cap = capacity.max(1);
        let mut channels = BTreeMap::new();
        for name in ["System", "Application", "Security", "Setup"] {
            channels.insert(name.to_string(), ChannelRing::new(name, cap));
        }
        Self {
            computer_name: computer_name.into(),
            default_capacity: cap,
            channels,
            sources: BTreeMap::new(),
            open_logs: BTreeMap::new(),
            next_source_handle: 1,
            next_log_handle: 1,
        }
    }

    /// Ensures a custom channel exists.
    pub fn create_channel(&mut self, name: impl Into<String>, capacity: Option<usize>) {
        let name = name.into();
        let cap = capacity.unwrap_or(self.default_capacity).max(1);
        self.channels
            .entry(name.clone())
            .or_insert_with(|| ChannelRing::new(name, cap));
    }

    /// `RegisterEventSourceW`: registers an event source targeting `channel`.
    pub fn register_event_source(
        &mut self,
        channel: &str,
        source_name: &str,
    ) -> EventLogResult<EventSourceHandle> {
        if source_name.is_empty() {
            return Err(EventLogError::InvalidParameter(
                "source name cannot be empty".to_string(),
            ));
        }
        let resolved_channel = self
            .resolve_channel_key(channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(channel.to_string()))?;

        let id = self.next_source_handle;
        self.next_source_handle = self.next_source_handle.wrapping_add(1).max(1);
        self.sources.insert(
            id,
            RegisteredSource {
                channel: resolved_channel,
                source_name: source_name.to_string(),
            },
        );
        Ok(EventSourceHandle(id))
    }

    /// `DeregisterEventSource`: closes an event source handle.
    pub fn deregister_event_source(&mut self, handle: EventSourceHandle) -> EventLogResult<()> {
        self.sources
            .remove(&handle.0)
            .map(|_| ())
            .ok_or(EventLogError::InvalidHandle)
    }

    /// `ReportEventW`: writes a new record to the source's channel and returns its monotonic `RecordNumber`.
    #[allow(clippy::too_many_arguments)]
    pub fn report_event(
        &mut self,
        handle: EventSourceHandle,
        level: EventLevel,
        category: u16,
        event_id: u32,
        timestamp: u32,
        user_sid: Option<&str>,
        strings: &[&str],
        raw_data: &[u8],
    ) -> EventLogResult<u32> {
        let src = self
            .sources
            .get(&handle.0)
            .ok_or(EventLogError::InvalidHandle)?
            .clone();
        let ring = self
            .channels
            .get_mut(&src.channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(src.channel.clone()))?;

        let record = EventRecord {
            record_number: 0,
            time_generated: timestamp,
            time_written: timestamp,
            event_id,
            level,
            category,
            channel: src.channel,
            source: src.source_name,
            computer_name: self.computer_name.clone(),
            user_sid: user_sid.map(|s| s.to_string()),
            strings: strings.iter().map(|s| (*s).to_string()).collect(),
            data: raw_data.to_vec(),
        };
        Ok(ring.push(record))
    }

    /// `OpenEventLogW`: opens a read/admin handle on a channel.
    pub fn open_event_log(&mut self, channel: &str) -> EventLogResult<EventLogHandle> {
        let resolved_channel = self
            .resolve_channel_key(channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(channel.to_string()))?;

        let id = self.next_log_handle;
        self.next_log_handle = self.next_log_handle.wrapping_add(1).max(1);
        self.open_logs.insert(
            id,
            OpenLogCursor {
                channel: resolved_channel,
                next_record_number: None,
                exhausted: false,
            },
        );
        Ok(EventLogHandle(id))
    }

    /// `CloseEventLog`: closes an open event log handle.
    pub fn close_event_log(&mut self, handle: EventLogHandle) -> EventLogResult<()> {
        self.open_logs
            .remove(&handle.0)
            .map(|_| ())
            .ok_or(EventLogError::InvalidHandle)
    }

    /// `ReadEventLogW`: reads up to `max_records` records forwards or backwards, sequentially or from a seek offset.
    pub fn read_event_log(
        &mut self,
        handle: EventLogHandle,
        flags: u32,
        record_offset: u32,
        max_records: usize,
    ) -> EventLogResult<Vec<EventRecord>> {
        let is_seek = (flags & EVENTLOG_SEEK_READ) != 0;
        let is_seq = (flags & EVENTLOG_SEQUENTIAL_READ) != 0;
        let is_fwd = (flags & EVENTLOG_FORWARDS_READ) != 0;
        let is_bwd = (flags & EVENTLOG_BACKWARDS_READ) != 0;

        if is_seek == is_seq {
            return Err(EventLogError::InvalidParameter(
                "must specify exactly one of EVENTLOG_SEQUENTIAL_READ or EVENTLOG_SEEK_READ"
                    .to_string(),
            ));
        }
        if is_fwd == is_bwd {
            return Err(EventLogError::InvalidParameter(
                "must specify exactly one of EVENTLOG_FORWARDS_READ or EVENTLOG_BACKWARDS_READ"
                    .to_string(),
            ));
        }
        if max_records == 0 {
            return Ok(Vec::new());
        }

        let cursor = self
            .open_logs
            .get_mut(&handle.0)
            .ok_or(EventLogError::InvalidHandle)?;
        let ring = self
            .channels
            .get(&cursor.channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(cursor.channel.clone()))?;

        if ring.records.is_empty() {
            return Ok(Vec::new());
        }

        let start_idx = if is_seek {
            cursor.exhausted = false;
            ring.records
                .iter()
                .position(|r| r.record_number == record_offset)
                .ok_or(EventLogError::RecordNotFound(record_offset))?
        } else {
            if cursor.exhausted {
                return Ok(Vec::new());
            }
            match cursor.next_record_number {
                None => {
                    if is_fwd {
                        0
                    } else {
                        ring.records.len() - 1
                    }
                }
                Some(target) => {
                    if is_fwd {
                        match ring.records.iter().position(|r| r.record_number >= target) {
                            Some(pos) => pos,
                            None => {
                                cursor.exhausted = true;
                                return Ok(Vec::new());
                            }
                        }
                    } else {
                        match ring.records.iter().rposition(|r| r.record_number <= target) {
                            Some(pos) => pos,
                            None => {
                                cursor.exhausted = true;
                                return Ok(Vec::new());
                            }
                        }
                    }
                }
            }
        };

        let mut out = Vec::with_capacity(max_records.min(ring.records.len()));
        if is_fwd {
            let mut idx = start_idx;
            while idx < ring.records.len() && out.len() < max_records {
                out.push(ring.records[idx].clone());
                idx += 1;
            }
            if idx < ring.records.len() {
                cursor.next_record_number = Some(ring.records[idx].record_number);
                cursor.exhausted = false;
            } else {
                cursor.next_record_number =
                    ring.newest_record_number().map(|n| n.saturating_add(1));
                cursor.exhausted = true;
            }
        } else {
            let mut idx = start_idx as isize;
            while idx >= 0 && out.len() < max_records {
                out.push(ring.records[idx as usize].clone());
                idx -= 1;
            }
            if idx >= 0 {
                cursor.next_record_number = Some(ring.records[idx as usize].record_number);
                cursor.exhausted = false;
            } else {
                cursor.next_record_number = None;
                cursor.exhausted = true;
            }
        }

        Ok(out)
    }

    /// `ClearEventLogW`: clears all records from the channel opened by `handle`.
    pub fn clear_event_log(&mut self, handle: EventLogHandle) -> EventLogResult<()> {
        let channel = self
            .open_logs
            .get(&handle.0)
            .ok_or(EventLogError::InvalidHandle)?
            .channel
            .clone();
        self.clear_channel(&channel)
    }

    /// Clears all records in a named channel and resets open cursors for that channel.
    pub fn clear_channel(&mut self, channel: &str) -> EventLogResult<()> {
        let key = self
            .resolve_channel_key(channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(channel.to_string()))?;
        if let Some(ring) = self.channels.get_mut(&key) {
            ring.clear();
        }
        for cursor in self.open_logs.values_mut() {
            if cursor.channel == key {
                cursor.next_record_number = None;
                cursor.exhausted = false;
            }
        }
        Ok(())
    }

    /// `GetNumberOfEventLogRecords`: returns the number of currently stored records in the channel.
    pub fn get_number_of_event_log_records(&self, handle: EventLogHandle) -> EventLogResult<usize> {
        let cursor = self
            .open_logs
            .get(&handle.0)
            .ok_or(EventLogError::InvalidHandle)?;
        let ring = self
            .channels
            .get(&cursor.channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(cursor.channel.clone()))?;
        Ok(ring.records.len())
    }

    /// `GetOldestEventLogRecord`: returns the oldest record number currently retained in the channel.
    pub fn get_oldest_event_log_record(
        &self,
        handle: EventLogHandle,
    ) -> EventLogResult<Option<u32>> {
        let cursor = self
            .open_logs
            .get(&handle.0)
            .ok_or(EventLogError::InvalidHandle)?;
        let ring = self
            .channels
            .get(&cursor.channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(cursor.channel.clone()))?;
        Ok(ring.oldest_record_number())
    }

    /// `EvtQuery` (wevtapi.dll): XPath-lite channel filter query.
    ///
    /// Supported query forms:
    /// - `"*"` (all records in channel)
    /// - `"*[System[<expr>]]"` where `<expr>` combines predicates with `and` / `or`:
    ///   - `Level=2`, `Level<=2`, `Level>=3`, `Level!=4`
    ///   - `EventID=1000`, `EventID>=1000`, `EventID<=2000`, `EventID!=0`
    ///   - `EventRecordID>=5`
    ///   - `Provider[@Name='Application Error']` (or double quotes)
    ///   - `TimeCreated[@SystemTime>=1700000000]`
    pub fn evt_query(&self, channel: &str, query: &str) -> EventLogResult<Vec<EventRecord>> {
        let key = self
            .resolve_channel_key(channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(channel.to_string()))?;
        let ring = self
            .channels
            .get(&key)
            .ok_or_else(|| EventLogError::ChannelNotFound(key))?;

        let filter = parse_xpath_lite(query)?;
        let matched = ring
            .records
            .iter()
            .filter(|rec| filter.matches(rec))
            .cloned()
            .collect();
        Ok(matched)
    }

    /// Exports an entire channel as a binary Windows `.evt` file (`ELF_LOGFILE_HEADER` + records).
    pub fn export_channel_evt(&self, channel: &str) -> EventLogResult<Vec<u8>> {
        let key = self
            .resolve_channel_key(channel)
            .ok_or_else(|| EventLogError::ChannelNotFound(channel.to_string()))?;
        let ring = self
            .channels
            .get(&key)
            .ok_or_else(|| EventLogError::ChannelNotFound(key))?;

        let mut records_blob = Vec::new();
        for rec in &ring.records {
            records_blob.extend_from_slice(&rec.to_evt_bytes());
        }

        let header_size: u32 = 48;
        let start_offset: u32 = header_size;
        let end_offset: u32 = header_size + records_blob.len() as u32;
        let current_rec = ring.next_record_number;
        let oldest_rec = ring.oldest_record_number().unwrap_or(0);
        let max_size: u32 = (end_offset + 4096).max(65536);

        let mut out = Vec::with_capacity(end_offset as usize);
        out.extend_from_slice(&header_size.to_le_bytes()); // HeaderSize
        out.extend_from_slice(&EVT_SIGNATURE.to_le_bytes()); // Signature "LfLe"
        out.extend_from_slice(&1u32.to_le_bytes()); // MajorVersion
        out.extend_from_slice(&1u32.to_le_bytes()); // MinorVersion
        out.extend_from_slice(&start_offset.to_le_bytes()); // StartOffset
        out.extend_from_slice(&end_offset.to_le_bytes()); // EndOffset
        out.extend_from_slice(&current_rec.to_le_bytes()); // CurrentRecordNumber
        out.extend_from_slice(&oldest_rec.to_le_bytes()); // OldestRecordNumber
        out.extend_from_slice(&max_size.to_le_bytes()); // MaxSize
        out.extend_from_slice(&0u32.to_le_bytes()); // Flags
        out.extend_from_slice(&0u32.to_le_bytes()); // Retention
        out.extend_from_slice(&header_size.to_le_bytes()); // EndHeaderSize
        out.extend_from_slice(&records_blob);
        Ok(out)
    }

    fn resolve_channel_key(&self, channel: &str) -> Option<String> {
        if self.channels.contains_key(channel) {
            return Some(channel.to_string());
        }
        let lower = channel.to_ascii_lowercase();
        self.channels
            .keys()
            .find(|k| k.to_ascii_lowercase() == lower)
            .cloned()
    }
}

// ---------------------------------------------------------------------------
// XPath-lite Filter Parser & Evaluator
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CmpOp {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

impl CmpOp {
    fn eval_u64(self, lhs: u64, rhs: u64) -> bool {
        match self {
            Self::Eq => lhs == rhs,
            Self::Ne => lhs != rhs,
            Self::Lt => lhs < rhs,
            Self::Le => lhs <= rhs,
            Self::Gt => lhs > rhs,
            Self::Ge => lhs >= rhs,
        }
    }
}

#[derive(Debug, Clone)]
enum Predicate {
    Level(CmpOp, u64),
    EventId(CmpOp, u64),
    RecordId(CmpOp, u64),
    TimeCreated(CmpOp, u64),
    ProviderName { name: String, negated: bool },
}

impl Predicate {
    fn matches(&self, rec: &EventRecord) -> bool {
        match self {
            Self::Level(op, val) => op.eval_u64(rec.level.wevt_level() as u64, *val),
            Self::EventId(op, val) => op.eval_u64(rec.event_id as u64, *val),
            Self::RecordId(op, val) => op.eval_u64(rec.record_number as u64, *val),
            Self::TimeCreated(op, val) => op.eval_u64(rec.time_generated as u64, *val),
            Self::ProviderName { name, negated } => {
                let eq = rec.source.eq_ignore_ascii_case(name);
                if *negated { !eq } else { eq }
            }
        }
    }
}

/// Disjunctive normal form: outer `Vec` is OR of inner AND clauses.
#[derive(Debug, Clone)]
enum XPathFilter {
    All,
    OrOfAnds(Vec<Vec<Predicate>>),
}

impl XPathFilter {
    fn matches(&self, rec: &EventRecord) -> bool {
        match self {
            Self::All => true,
            Self::OrOfAnds(clauses) => clauses
                .iter()
                .any(|and_group| and_group.iter().all(|p| p.matches(rec))),
        }
    }
}

fn parse_xpath_lite(query: &str) -> EventLogResult<XPathFilter> {
    let q = query.trim();
    if q.is_empty() || q == "*" {
        return Ok(XPathFilter::All);
    }

    let inner = if let Some(rest) = q.strip_prefix("*[System[") {
        rest.strip_suffix("]]")
            .ok_or_else(|| EventLogError::InvalidQuery(query.to_string()))?
            .trim()
    } else if let Some(rest) = q.strip_prefix("*[") {
        rest.strip_suffix(']')
            .ok_or_else(|| EventLogError::InvalidQuery(query.to_string()))?
            .trim()
    } else {
        return Err(EventLogError::InvalidQuery(query.to_string()));
    };

    if inner.is_empty() {
        return Ok(XPathFilter::All);
    }

    let or_parts = split_keyword_outside_quotes(inner, "or");
    let mut clauses = Vec::with_capacity(or_parts.len());
    for or_part in or_parts {
        let and_parts = split_keyword_outside_quotes(or_part, "and");
        let mut preds = Vec::with_capacity(and_parts.len());
        for raw_pred in and_parts {
            let trimmed = strip_outer_parens(raw_pred.trim());
            preds.push(parse_single_predicate(trimmed)?);
        }
        clauses.push(preds);
    }
    Ok(XPathFilter::OrOfAnds(clauses))
}

fn strip_outer_parens(mut s: &str) -> &str {
    loop {
        if s.starts_with('(') && s.ends_with(')') && s.len() >= 2 {
            s = s[1..s.len() - 1].trim();
        } else {
            return s;
        }
    }
}

fn split_keyword_outside_quotes<'a>(input: &'a str, kw: &str) -> Vec<&'a str> {
    let bytes = input.as_bytes();
    let kw_bytes = kw.as_bytes();
    let mut out = Vec::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut start = 0usize;
    let mut i = 0usize;

    while i < bytes.len() {
        match bytes[i] {
            b'\'' if !in_double => in_single = !in_single,
            b'"' if !in_single => in_double = !in_double,
            _ if !in_single && !in_double => {
                if i + kw_bytes.len() <= bytes.len() {
                    let slice = &input[i..i + kw_bytes.len()];
                    let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')';
                    let next_ok = i + kw_bytes.len() == bytes.len()
                        || bytes[i + kw_bytes.len()].is_ascii_whitespace()
                        || bytes[i + kw_bytes.len()] == b'(';
                    if prev_ok && next_ok && slice.eq_ignore_ascii_case(kw) {
                        out.push(input[start..i].trim());
                        i += kw_bytes.len();
                        start = i;
                        continue;
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    out.push(input[start..].trim());
    out
}

fn parse_single_predicate(pred: &str) -> EventLogResult<Predicate> {
    if let Some(rest) = pred.strip_prefix("Provider[") {
        let inner = rest
            .strip_suffix(']')
            .ok_or_else(|| EventLogError::InvalidQuery(pred.to_string()))?
            .trim();
        let (lhs, op, rhs) = split_cmp(inner)
            .ok_or_else(|| EventLogError::InvalidQuery(pred.to_string()))?;
        if lhs != "@Name" {
            return Err(EventLogError::InvalidQuery(pred.to_string()));
        }
        let negated = match op {
            CmpOp::Eq => false,
            CmpOp::Ne => true,
            _ => return Err(EventLogError::InvalidQuery(pred.to_string())),
        };
        let unquoted = rhs
            .trim()
            .trim_matches('\'')
            .trim_matches('"')
            .to_string();
        return Ok(Predicate::ProviderName {
            name: unquoted,
            negated,
        });
    }

    if let Some(rest) = pred.strip_prefix("TimeCreated[") {
        let inner = rest
            .strip_suffix(']')
            .ok_or_else(|| EventLogError::InvalidQuery(pred.to_string()))?
            .trim();
        let (lhs, op, rhs) = split_cmp(inner)
            .ok_or_else(|| EventLogError::InvalidQuery(pred.to_string()))?;
        if lhs != "@SystemTime" {
            return Err(EventLogError::InvalidQuery(pred.to_string()));
        }
        let val: u64 = rhs
            .trim()
            .parse()
            .map_err(|_| EventLogError::InvalidQuery(pred.to_string()))?;
        return Ok(Predicate::TimeCreated(op, val));
    }

    let (lhs, op, rhs) =
        split_cmp(pred).ok_or_else(|| EventLogError::InvalidQuery(pred.to_string()))?;
    let val: u64 = rhs
        .trim()
        .parse()
        .map_err(|_| EventLogError::InvalidQuery(pred.to_string()))?;

    match lhs {
        "Level" => Ok(Predicate::Level(op, val)),
        "EventID" => Ok(Predicate::EventId(op, val)),
        "EventRecordID" => Ok(Predicate::RecordId(op, val)),
        _ => Err(EventLogError::InvalidQuery(pred.to_string())),
    }
}

fn split_cmp(expr: &str) -> Option<(&str, CmpOp, &str)> {
    for (token, op) in [
        ("<=", CmpOp::Le),
        (">=", CmpOp::Ge),
        ("!=", CmpOp::Ne),
        ("=", CmpOp::Eq),
        ("<", CmpOp::Lt),
        (">", CmpOp::Gt),
    ] {
        if let Some(idx) = expr.find(token) {
            let lhs = expr[..idx].trim();
            let rhs = expr[idx + token.len()..].trim();
            return Some((lhs, op, rhs));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Binary Helpers
// ---------------------------------------------------------------------------

fn encode_utf16le_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn decode_utf16le_nul(bytes: &[u8], start: usize) -> EventLogResult<(String, usize)> {
    if start >= bytes.len() {
        return Err(EventLogError::CorruptEvtRecord(
            "unexpected EOF while reading UTF-16LE string".to_string(),
        ));
    }
    let mut units = Vec::new();
    let mut pos = start;
    while pos + 1 < bytes.len() {
        let unit = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]);
        pos += 2;
        if unit == 0 {
            let s = String::from_utf16_lossy(&units);
            return Ok((s, pos));
        }
        units.push(unit);
    }
    Err(EventLogError::CorruptEvtRecord(
        "unterminated UTF-16LE string".to_string(),
    ))
}

fn read_u16_le(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_eviction_preserves_monotonic_record_ids() {
        let mut svc = EventLogService::with_capacity("VIBE-BOX", 3);
        let src = svc
            .register_event_source("System", "Service Control Manager")
            .expect("register");

        for i in 1..=5u32 {
            let id = svc
                .report_event(
                    src,
                    EventLevel::Information,
                    0,
                    7000 + i,
                    1_700_000_000 + i,
                    None,
                    &["spoolsv"],
                    &[],
                )
                .expect("report");
            assert_eq!(id, i);
        }

        let log = svc.open_event_log("System").expect("open");
        assert_eq!(svc.get_number_of_event_log_records(log).unwrap(), 3);
        assert_eq!(svc.get_oldest_event_log_record(log).unwrap(), Some(3));

        let recs = svc
            .read_event_log(
                log,
                EVENTLOG_SEQUENTIAL_READ | EVENTLOG_FORWARDS_READ,
                0,
                10,
            )
            .expect("read");
        let ids: Vec<u32> = recs.iter().map(|r| r.record_number).collect();
        assert_eq!(ids, vec![3, 4, 5]);
        svc.deregister_event_source(src).expect("deregister");
        svc.close_event_log(log).expect("close");
    }

    #[test]
    fn read_forwards_backwards_seek_and_clear() {
        let mut svc = EventLogService::new("HOST01");
        let src = svc
            .register_event_source("Application", "AppErr")
            .expect("register");
        for i in 1..=4u32 {
            svc.report_event(
                src,
                EventLevel::Warning,
                1,
                100 + i,
                1_700_000_100 + i,
                None,
                &["msg"],
                &[],
            )
            .expect("report");
        }

        let log = svc.open_event_log("Application").expect("open");
        // Read backwards 2 at a time
        let b1 = svc
            .read_event_log(
                log,
                EVENTLOG_SEQUENTIAL_READ | EVENTLOG_BACKWARDS_READ,
                0,
                2,
            )
            .expect("b1");
        assert_eq!(
            b1.iter().map(|r| r.record_number).collect::<Vec<_>>(),
            vec![4, 3]
        );
        let b2 = svc
            .read_event_log(
                log,
                EVENTLOG_SEQUENTIAL_READ | EVENTLOG_BACKWARDS_READ,
                0,
                2,
            )
            .expect("b2");
        assert_eq!(
            b2.iter().map(|r| r.record_number).collect::<Vec<_>>(),
            vec![2, 1]
        );

        // Seek to record 2 and read forwards
        let s1 = svc
            .read_event_log(log, EVENTLOG_SEEK_READ | EVENTLOG_FORWARDS_READ, 2, 2)
            .expect("seek");
        assert_eq!(
            s1.iter().map(|r| r.record_number).collect::<Vec<_>>(),
            vec![2, 3]
        );

        // Clear log
        svc.clear_event_log(log).expect("clear");
        assert_eq!(svc.get_number_of_event_log_records(log).unwrap(), 0);
    }

    #[test]
    fn xpath_lite_query_filters_level_event_id_and_provider() {
        let mut svc = EventLogService::new("HOST01");
        let s_err = svc
            .register_event_source("Application", "Application Error")
            .unwrap();
        let s_info = svc
            .register_event_source("Application", "MsiInstaller")
            .unwrap();

        svc.report_event(
            s_err,
            EventLevel::Critical,
            0,
            1000,
            1_700_000_010,
            None,
            &["crash.exe"],
            &[],
        )
        .unwrap();
        svc.report_event(
            s_err,
            EventLevel::Error,
            0,
            1001,
            1_700_000_020,
            None,
            &["werfault"],
            &[],
        )
        .unwrap();
        svc.report_event(
            s_info,
            EventLevel::Information,
            0,
            11707,
            1_700_000_030,
            None,
            &["installed"],
            &[],
        )
        .unwrap();

        let all = svc.evt_query("Application", "*").unwrap();
        assert_eq!(all.len(), 3);

        let severe = svc
            .evt_query("Application", "*[System[Level<=2 and EventID>=1000]]")
            .unwrap();
        assert_eq!(severe.len(), 2);

        let provider = svc
            .evt_query(
                "Application",
                "*[System[Provider[@Name='MsiInstaller'] or EventID=1000]]",
            )
            .unwrap();
        assert_eq!(provider.len(), 2);
        assert_eq!(provider[0].event_id, 1000);
        assert_eq!(provider[1].event_id, 11707);
    }

    #[test]
    fn evt_binary_record_and_channel_export_roundtrip() {
        let mut svc = EventLogService::new("VIBE-NT");
        let src = svc
            .register_event_source("Security", "Microsoft-Windows-Security-Auditing")
            .unwrap();
        svc.report_event(
            src,
            EventLevel::AuditSuccess,
            12544,
            4624,
            1_700_123_456,
            Some("S-1-5-21-1001"),
            &["vida", "VIBE-NT"],
            &[0xDE, 0xAD, 0xBE, 0xEF],
        )
        .unwrap();

        let exported = svc.export_channel_evt("Security").unwrap();
        // Verify 48-byte ELF_LOGFILE_HEADER
        assert_eq!(read_u32_le(&exported, 0), 48);
        assert_eq!(read_u32_le(&exported, 4), EVT_SIGNATURE);

        // Parse first EVENTLOGRECORD starting at offset 48
        let parsed = EventRecord::from_evt_bytes(&exported[48..], "Security").expect("parse");
        assert_eq!(parsed.record_number, 1);
        assert_eq!(parsed.event_id, 4624);
        assert_eq!(parsed.level, EventLevel::AuditSuccess);
        assert_eq!(parsed.category, 12544);
        assert_eq!(parsed.source, "Microsoft-Windows-Security-Auditing");
        assert_eq!(parsed.computer_name, "VIBE-NT");
        assert_eq!(parsed.user_sid.as_deref(), Some("S-1-5-21-1001"));
        assert_eq!(parsed.strings, vec!["vida", "VIBE-NT"]);
        assert_eq!(parsed.data, vec![0xDE, 0xAD, 0xBE, 0xEF]);
    }
}
