//! Event Viewer (`.EVT`) binary log file header, EOF marker, and record parser.
//! Grounded in `/home/dev/src/win2k/private/eventlog/server/elfdef.h`,
//! `/home/dev/src/NT-782/PRIVATE/EVENTLOG/SERVER/ELFDEF.H`, and
//! `/home/dev/src/NT-782/PUBLIC/SDK/INC/WINNT.H`.

pub const ELF_LOG_FILE_SIGNATURE: u32 = 0x654c_664c; // ASCII "LfLe"
pub const ELF_RECORD_SIGNATURE: u32 = 0x654c_6652; // ASCII "RfLe"

pub const ELF_LOGFILE_HEADER_SIZE: usize = 48; // 12 * u32
pub const ELF_EOF_RECORD_SIZE: usize = 40; // 10 * u32
pub const EVENTLOGRECORD_FIXED_SIZE: usize = 56; // 14 * u32 (WORD fields packed)

pub const ELF_EOF_ONE: u32 = 0x1111_1111;
pub const ELF_EOF_TWO: u32 = 0x2222_2222;
pub const ELF_EOF_THREE: u32 = 0x3333_3333;
pub const ELF_EOF_FOUR: u32 = 0x4444_4444;

pub const ELF_LOGFILE_HEADER_DIRTY: u32 = 0x0001;
pub const ELF_LOGFILE_HEADER_WRAP: u32 = 0x0002;
pub const ELF_LOGFILE_LOGFULL_WRITTEN: u32 = 0x0004;
pub const ELF_LOGFILE_ARCHIVE_SET: u32 = 0x0008;

pub const EVENTLOG_SUCCESS: u16 = 0x0000;
pub const EVENTLOG_ERROR_TYPE: u16 = 0x0001;
pub const EVENTLOG_WARNING_TYPE: u16 = 0x0002;
pub const EVENTLOG_INFORMATION_TYPE: u16 = 0x0004;
pub const EVENTLOG_AUDIT_SUCCESS: u16 = 0x0008;
pub const EVENTLOG_AUDIT_FAILURE: u16 = 0x0010;

#[inline]
fn rd_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn rd_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ElfLogfileHeader {
    pub header_size: u32,
    pub signature: u32,
    pub major_version: u32,
    pub minor_version: u32,
    pub start_offset: u32,
    pub end_offset: u32,
    pub current_record_number: u32,
    pub oldest_record_number: u32,
    pub max_size: u32,
    pub flags: u32,
    pub retention: u32,
    pub end_header_size: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EventLogRecord {
    pub length: u32,
    pub reserved: u32,
    pub record_number: u32,
    pub time_generated: u32,
    pub time_written: u32,
    pub event_id: u32,
    pub event_type: u16,
    pub num_strings: u16,
    pub event_category: u16,
    pub reserved_flags: u16,
    pub closing_record_number: u32,
    pub string_offset: u32,
    pub user_sid_length: u32,
    pub user_sid_offset: u32,
    pub data_length: u32,
    pub data_offset: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EvtSummary {
    pub valid: bool,
    pub total_records: u32,
    pub error_count: u32,
    pub warning_count: u32,
    pub info_count: u32,
    pub audit_success_count: u32,
    pub audit_failure_count: u32,
    pub eof_found: bool,
}

pub fn parse_header(buf: &[u8]) -> Option<ElfLogfileHeader> {
    if buf.len() < ELF_LOGFILE_HEADER_SIZE {
        return None;
    }
    let header_size = rd_u32(buf, 0);
    let signature = rd_u32(buf, 4);
    let end_header_size = rd_u32(buf, 44);
    if signature != ELF_LOG_FILE_SIGNATURE
        || header_size != ELF_LOGFILE_HEADER_SIZE as u32
        || end_header_size != ELF_LOGFILE_HEADER_SIZE as u32
    {
        return None;
    }
    Some(ElfLogfileHeader {
        header_size,
        signature,
        major_version: rd_u32(buf, 8),
        minor_version: rd_u32(buf, 12),
        start_offset: rd_u32(buf, 16),
        end_offset: rd_u32(buf, 20),
        current_record_number: rd_u32(buf, 24),
        oldest_record_number: rd_u32(buf, 28),
        max_size: rd_u32(buf, 32),
        flags: rd_u32(buf, 36),
        retention: rd_u32(buf, 40),
        end_header_size,
    })
}

pub fn is_eof_record(buf: &[u8], off: usize) -> bool {
    if off + ELF_EOF_RECORD_SIZE > buf.len() {
        return false;
    }
    let sz_beg = rd_u32(buf, off);
    let sz_end = rd_u32(buf, off + 36);
    sz_beg == ELF_EOF_RECORD_SIZE as u32
        && sz_end == ELF_EOF_RECORD_SIZE as u32
        && rd_u32(buf, off + 4) == ELF_EOF_ONE
        && rd_u32(buf, off + 8) == ELF_EOF_TWO
        && rd_u32(buf, off + 12) == ELF_EOF_THREE
        && rd_u32(buf, off + 16) == ELF_EOF_FOUR
}

pub fn parse_record(buf: &[u8], off: usize) -> Option<EventLogRecord> {
    if off + EVENTLOGRECORD_FIXED_SIZE + 4 > buf.len() {
        return None;
    }
    let length = rd_u32(buf, off) as usize;
    if length < EVENTLOGRECORD_FIXED_SIZE + 4 || off + length > buf.len() {
        return None;
    }
    let reserved = rd_u32(buf, off + 4);
    if reserved != ELF_RECORD_SIGNATURE {
        return None;
    }
    let end_length = rd_u32(buf, off + length - 4) as usize;
    if end_length != length {
        return None;
    }
    Some(EventLogRecord {
        length: length as u32,
        reserved,
        record_number: rd_u32(buf, off + 8),
        time_generated: rd_u32(buf, off + 12),
        time_written: rd_u32(buf, off + 16),
        event_id: rd_u32(buf, off + 20),
        event_type: rd_u16(buf, off + 24),
        num_strings: rd_u16(buf, off + 26),
        event_category: rd_u16(buf, off + 28),
        reserved_flags: rd_u16(buf, off + 30),
        closing_record_number: rd_u32(buf, off + 32),
        string_offset: rd_u32(buf, off + 36),
        user_sid_length: rd_u32(buf, off + 40),
        user_sid_offset: rd_u32(buf, off + 44),
        data_length: rd_u32(buf, off + 48),
        data_offset: rd_u32(buf, off + 52),
    })
}

pub fn scan_evt(buf: &[u8]) -> EvtSummary {
    let hdr = match parse_header(buf) {
        Some(h) => h,
        None => return EvtSummary::default(),
    };
    let mut summary = EvtSummary {
        valid: true,
        ..EvtSummary::default()
    };
    let mut off = hdr.start_offset as usize;
    if off < ELF_LOGFILE_HEADER_SIZE {
        off = ELF_LOGFILE_HEADER_SIZE;
    }
    while off + 8 <= buf.len() {
        if is_eof_record(buf, off) {
            summary.eof_found = true;
            break;
        }
        match parse_record(buf, off) {
            Some(rec) => {
                summary.total_records += 1;
                match rec.event_type {
                    EVENTLOG_ERROR_TYPE => summary.error_count += 1,
                    EVENTLOG_WARNING_TYPE => summary.warning_count += 1,
                    EVENTLOG_INFORMATION_TYPE | EVENTLOG_SUCCESS => summary.info_count += 1,
                    EVENTLOG_AUDIT_SUCCESS => summary.audit_success_count += 1,
                    EVENTLOG_AUDIT_FAILURE => summary.audit_failure_count += 1,
                    _ => {}
                }
                off += rec.length as usize;
            }
            None => break,
        }
    }
    summary
}

pub fn event_type_name(event_type: u16) -> &'static [u8] {
    match event_type {
        EVENTLOG_SUCCESS => b"Success",
        EVENTLOG_ERROR_TYPE => b"Error",
        EVENTLOG_WARNING_TYPE => b"Warning",
        EVENTLOG_INFORMATION_TYPE => b"Information",
        EVENTLOG_AUDIT_SUCCESS => b"Success Audit",
        EVENTLOG_AUDIT_FAILURE => b"Failure Audit",
        _ => b"Unknown",
    }
}

pub fn write_header_to_out(hdr: &ElfLogfileHeader, out: &mut [u8]) -> usize {
    if out.len() < 48 {
        return 0;
    }
    let fields = [
        hdr.header_size,
        hdr.signature,
        hdr.major_version,
        hdr.minor_version,
        hdr.start_offset,
        hdr.end_offset,
        hdr.current_record_number,
        hdr.oldest_record_number,
        hdr.max_size,
        hdr.flags,
        hdr.retention,
        hdr.end_header_size,
    ];
    for (i, v) in fields.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
    }
    48
}
