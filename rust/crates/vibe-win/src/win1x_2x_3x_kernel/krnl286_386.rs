//! Windows 3.0 / 3.1 / 3.11 Standard (`KRNL286.EXE`) and 386 Enhanced Mode
//! (`KRNL386.EXE`) kernel in 100% Rust.
//!
//! Provides the 16-bit NE (New Executable) module and segment table loader,
//! cooperative task scheduler (`Yield`, `WaitEvent`, `PostAppMessage`),
//! Global and Local movable/discardable/fixed heap handles, `WIN.INI` /
//! `SYSTEM.INI` profile APIs, DDE conversation brokerage, and the OLE 1.0 /
//! 2.0 server registry. Zero real Microsoft binaries are loaded.

use std::collections::{BTreeMap, VecDeque};

/// Windows 3.x release version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Win3xVersion {
    Win30,
    Win31,
    Win311,
}

impl Win3xVersion {
    pub const fn expected_win_ver_word(self) -> u16 {
        match self {
            Self::Win30 => 0x0300,
            Self::Win31 => 0x030A,
            Self::Win311 => 0x030B,
        }
    }

    pub const fn version_string(self) -> &'static str {
        match self {
            Self::Win30 => "3.00",
            Self::Win31 => "3.10",
            Self::Win311 => "3.11",
        }
    }
}

/// Operating mode of the 16-bit protected-mode kernel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KernelMode {
    /// 80286 Standard Mode (`KRNL286.EXE`).
    Standard286,
    /// 80386 Enhanced Mode (`KRNL386.EXE`) with virtual memory paging and DOS VM boxes.
    Enhanced386,
}

impl KernelMode {
    pub const fn kernel_binary_name(self) -> &'static str {
        match self {
            Self::Standard286 => "KRNL286.EXE",
            Self::Enhanced386 => "KRNL386.EXE",
        }
    }
}

/// NE segment attribute bitflags.
pub mod ne_seg_flags {
    pub const DATA: u16 = 0x0001;
    pub const MOVEABLE: u16 = 0x0010;
    pub const PURE_SHAREABLE: u16 = 0x0020;
    pub const PRELOAD: u16 = 0x0040;
    pub const READONLY_OR_EXECONLY: u16 = 0x0080;
    pub const RELOCINFO: u16 = 0x0100;
    pub const DISCARDABLE: u16 = 0x1000;
}

/// Global/Local heap allocation flags (Win16 `GMEM_*` / `LMEM_*`).
pub mod heap_flags {
    pub const FIXED: u16 = 0x0000;
    pub const MOVEABLE: u16 = 0x0002;
    pub const ZEROINIT: u16 = 0x0040;
    pub const DISCARDABLE: u16 = 0x0F00;
}

/// Standard Win16 DDE window message numbers.
pub mod dde_msg {
    pub const WM_DDE_INITIATE: u16 = 0x03E0;
    pub const WM_DDE_TERMINATE: u16 = 0x03E1;
    pub const WM_DDE_ADVISE: u16 = 0x03E2;
    pub const WM_DDE_UNADVISE: u16 = 0x03E3;
    pub const WM_DDE_ACK: u16 = 0x03E4;
    pub const WM_DDE_DATA: u16 = 0x03E5;
    pub const WM_DDE_REQUEST: u16 = 0x03E6;
    pub const WM_DDE_POKE: u16 = 0x03E7;
    pub const WM_DDE_EXECUTE: u16 = 0x03E8;
}

/// Parsed fields from a 16-bit NE (New Executable) image header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeHeaderInfo {
    pub ne_offset: u32,
    pub linker_major: u8,
    pub linker_minor: u8,
    pub module_flags: u16,
    pub auto_data_seg: u16,
    pub init_heap_size: u16,
    pub init_stack_size: u16,
    pub entry_ip: u16,
    pub entry_cs: u16,
    pub seg_count: u16,
    pub mod_ref_count: u16,
    pub seg_table_offset: u16,
    pub align_shift: u16,
    pub expected_win_ver: u16,
    pub is_dll: bool,
}

/// One segment descriptor in a loaded 16-bit NE module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeSegmentEntry {
    pub index: u16,
    pub selector: u16,
    pub file_offset: u32,
    pub length: u32,
    pub flags: u16,
    pub min_alloc: u32,
    pub loaded: bool,
    pub discarded: bool,
    pub data: Vec<u8>,
}

/// Exported 16-bit entry point in an NE module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeExport {
    pub ordinal: u16,
    pub name: String,
    pub segment: u16,
    pub offset: u16,
}

/// Loaded 16-bit NE module tracked by `KRNL286` / `KRNL386`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeModule {
    pub hmodule: u16,
    pub name: String,
    pub description: String,
    pub is_dll: bool,
    pub ref_count: u32,
    pub expected_win_ver: u16,
    pub entry_cs: u16,
    pub entry_ip: u16,
    pub segments: Vec<NeSegmentEntry>,
    pub imports: Vec<String>,
    pub exports: Vec<NeExport>,
    pub rust_native_builtin: bool,
}

impl NeModule {
    pub fn find_export_by_name(&self, name: &str) -> Option<&NeExport> {
        self.exports
            .iter()
            .find(|e| e.name.eq_ignore_ascii_case(name))
    }

    pub fn find_export_by_ordinal(&self, ordinal: u16) -> Option<&NeExport> {
        self.exports.iter().find(|e| e.ordinal == ordinal)
    }
}

/// Parses a 16-bit MZ + NE executable header and its segment table descriptors.
pub fn parse_ne_header(bytes: &[u8]) -> Result<(NeHeaderInfo, Vec<NeSegmentEntry>), String> {
    if bytes.len() < 0x40 {
        return Err("Image too small for MZ header".to_string());
    }
    if &bytes[0..2] != b"MZ" {
        return Err("Missing MZ signature".to_string());
    }
    let ne_offset = read_u32_le(bytes, 0x3C)? as usize;
    if ne_offset + 0x40 > bytes.len() {
        return Err("NE header offset out of bounds".to_string());
    }
    if &bytes[ne_offset..ne_offset + 2] != b"NE" {
        return Err("Missing NE signature".to_string());
    }

    let linker_major = bytes[ne_offset + 0x02];
    let linker_minor = bytes[ne_offset + 0x03];
    let module_flags = read_u16_le(bytes, ne_offset + 0x0C)?;
    let auto_data_seg = read_u16_le(bytes, ne_offset + 0x0E)?;
    let init_heap_size = read_u16_le(bytes, ne_offset + 0x10)?;
    let init_stack_size = read_u16_le(bytes, ne_offset + 0x12)?;
    let entry_ip = read_u16_le(bytes, ne_offset + 0x14)?;
    let entry_cs = read_u16_le(bytes, ne_offset + 0x16)?;
    let seg_count = read_u16_le(bytes, ne_offset + 0x1C)?;
    let mod_ref_count = read_u16_le(bytes, ne_offset + 0x1E)?;
    let seg_table_offset = read_u16_le(bytes, ne_offset + 0x22)?;
    let align_shift_raw = read_u16_le(bytes, ne_offset + 0x32)?;
    let align_shift = if align_shift_raw == 0 {
        9
    } else {
        align_shift_raw.min(16)
    };
    let expected_win_ver = read_u16_le(bytes, ne_offset + 0x3E)?;

    let mut segments = Vec::with_capacity(usize::from(seg_count));
    let table_start = ne_offset + usize::from(seg_table_offset);
    for idx in 0..seg_count {
        let off = table_start + usize::from(idx) * 8;
        if off + 8 > bytes.len() {
            return Err(format!("NE segment table truncated at index {idx}"));
        }
        let sector = u32::from(read_u16_le(bytes, off)?);
        let raw_len = u32::from(read_u16_le(bytes, off + 2)?);
        let flags = read_u16_le(bytes, off + 4)?;
        let raw_min = u32::from(read_u16_le(bytes, off + 6)?);
        let file_offset = sector.checked_shl(u32::from(align_shift)).unwrap_or(0);
        let length = if sector != 0 && raw_len == 0 {
            65_536
        } else {
            raw_len
        };
        let min_alloc = if raw_min == 0 {
            length.max(65_536)
        } else {
            raw_min
        };
        let preload = (flags & ne_seg_flags::PRELOAD) != 0;
        let mut data = Vec::new();
        if preload && sector != 0 && (file_offset as usize) + (length as usize) <= bytes.len() {
            data.extend_from_slice(
                &bytes[(file_offset as usize)..(file_offset as usize + length as usize)],
            );
        }
        segments.push(NeSegmentEntry {
            index: idx + 1,
            selector: 0,
            file_offset,
            length,
            flags,
            min_alloc,
            loaded: preload,
            discarded: false,
            data,
        });
    }

    let info = NeHeaderInfo {
        ne_offset: ne_offset as u32,
        linker_major,
        linker_minor,
        module_flags,
        auto_data_seg,
        init_heap_size,
        init_stack_size,
        entry_ip,
        entry_cs,
        seg_count,
        mod_ref_count,
        seg_table_offset,
        align_shift,
        expected_win_ver,
        is_dll: (module_flags & 0x8000) != 0,
    };
    Ok((info, segments))
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Result<u16, String> {
    if offset + 2 > bytes.len() {
        return Err(format!("Read u16 out of bounds at {offset:#x}"));
    }
    Ok(u16::from_le_bytes([bytes[offset], bytes[offset + 1]]))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32, String> {
    if offset + 4 > bytes.len() {
        return Err(format!("Read u32 out of bounds at {offset:#x}"));
    }
    Ok(u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]))
}

/// Cooperative task execution state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskState {
    Ready,
    Running,
    WaitingEvent,
    Terminated,
}

/// Queued Win16 message posted via `PostAppMessage`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppMessage {
    pub hwnd: u16,
    pub msg: u16,
    pub wparam: u16,
    pub lparam: u32,
}

/// A cooperative Win16 task scheduled by `KRNL286` / `KRNL386`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CooperativeTask {
    pub htask: u16,
    pub hmodule: u16,
    pub name: String,
    pub state: TaskState,
    pub event_count: i32,
    pub msg_queue: VecDeque<AppMessage>,
    pub yield_count: u64,
}

/// A single allocation block in the Global or Local segmented heap.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeapBlock {
    pub handle: u16,
    pub flags: u16,
    pub size: usize,
    pub lock_count: u16,
    pub discarded: bool,
    pub address: u32,
    pub data: Vec<u8>,
}

impl HeapBlock {
    pub fn is_moveable(&self) -> bool {
        (self.flags & heap_flags::MOVEABLE) != 0
    }

    pub fn is_discardable(&self) -> bool {
        (self.flags & heap_flags::DISCARDABLE) == heap_flags::DISCARDABLE
    }
}

/// Win16 Global or Local heap manager supporting fixed, movable, and discardable handles.
#[derive(Debug, Clone)]
pub struct SegmentedHeap {
    base_address: u32,
    next_handle: u16,
    next_address: u32,
    blocks: BTreeMap<u16, HeapBlock>,
}

impl SegmentedHeap {
    pub fn new(base_address: u32, initial_handle: u16) -> Self {
        Self {
            base_address,
            next_handle: initial_handle,
            next_address: base_address,
            blocks: BTreeMap::new(),
        }
    }

    pub fn alloc(&mut self, flags: u16, size: usize) -> Result<u16, String> {
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(8);
        if self.next_handle == 0 {
            self.next_handle = 8;
        }
        let addr = self.next_address;
        let aligned = (size + 15) & !15;
        self.next_address = self.next_address.saturating_add(aligned as u32);
        let fill = if (flags & heap_flags::ZEROINIT) != 0 {
            0u8
        } else {
            0xCCu8
        };
        let block = HeapBlock {
            handle,
            flags,
            size,
            lock_count: 0,
            discarded: false,
            address: addr,
            data: vec![fill; size],
        };
        self.blocks.insert(handle, block);
        Ok(handle)
    }

    pub fn realloc(&mut self, handle: u16, new_size: usize, new_flags: Option<u16>) -> Result<u16, String> {
        let block = self
            .blocks
            .get_mut(&handle)
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))?;
        if let Some(f) = new_flags {
            block.flags = f;
        }
        if new_size == 0 && block.is_discardable() && block.lock_count == 0 {
            block.discarded = true;
            block.data.clear();
            block.size = 0;
            return Ok(handle);
        }
        let fill = if (block.flags & heap_flags::ZEROINIT) != 0 {
            0u8
        } else {
            0xCCu8
        };
        block.discarded = false;
        block.data.resize(new_size, fill);
        block.size = new_size;
        Ok(handle)
    }

    pub fn lock(&mut self, handle: u16) -> Result<u32, String> {
        let block = self
            .blocks
            .get_mut(&handle)
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))?;
        if block.discarded {
            return Err(format!("Cannot lock discarded handle {handle:#x}"));
        }
        block.lock_count = block.lock_count.saturating_add(1);
        Ok(block.address)
    }

    pub fn unlock(&mut self, handle: u16) -> Result<u16, String> {
        let block = self
            .blocks
            .get_mut(&handle)
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))?;
        block.lock_count = block.lock_count.saturating_sub(1);
        Ok(block.lock_count)
    }

    /// Discards an unlocked discardable handle, returning true if discarded.
    pub fn discard(&mut self, handle: u16) -> Result<bool, String> {
        let block = self
            .blocks
            .get_mut(&handle)
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))?;
        if !block.is_discardable() || block.lock_count > 0 {
            return Ok(false);
        }
        block.discarded = true;
        block.data.clear();
        Ok(true)
    }

    /// Compacts unlocked movable blocks and optionally discards unlocked discardable blocks.
    /// Returns total bytes reclaimed or compacted.
    pub fn compact(&mut self, reclaim_discardable: bool) -> usize {
        let mut cursor = self.base_address;
        let mut bytes_reclaimed = 0usize;

        for block in self.blocks.values_mut() {
            if reclaim_discardable
                && block.is_discardable()
                && block.lock_count == 0
                && !block.discarded
            {
                bytes_reclaimed += block.data.len();
                block.discarded = true;
                block.data.clear();
                continue;
            }
            if block.discarded {
                continue;
            }
            let aligned = ((block.size + 15) & !15) as u32;
            if block.is_moveable() && block.lock_count == 0 {
                block.address = cursor;
                cursor = cursor.saturating_add(aligned);
            } else {
                let end = block.address.saturating_add(aligned);
                if end > cursor {
                    cursor = end;
                }
            }
        }
        self.next_address = cursor;
        bytes_reclaimed
    }

    pub fn free(&mut self, handle: u16) -> Result<(), String> {
        self.blocks
            .remove(&handle)
            .map(|_| ())
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))
    }

    pub fn write_bytes(&mut self, handle: u16, offset: usize, src: &[u8]) -> Result<(), String> {
        let block = self
            .blocks
            .get_mut(&handle)
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))?;
        if block.discarded {
            return Err(format!("Handle {handle:#x} is discarded"));
        }
        if offset + src.len() > block.data.len() {
            return Err("Write exceeds heap block size".to_string());
        }
        block.data[offset..offset + src.len()].copy_from_slice(src);
        Ok(())
    }

    pub fn read_bytes(&self, handle: u16, offset: usize, len: usize) -> Result<&[u8], String> {
        let block = self
            .blocks
            .get(&handle)
            .ok_or_else(|| format!("Invalid heap handle {handle:#x}"))?;
        if block.discarded {
            return Err(format!("Handle {handle:#x} is discarded"));
        }
        if offset + len > block.data.len() {
            return Err("Read exceeds heap block size".to_string());
        }
        Ok(&block.data[offset..offset + len])
    }

    pub fn get_block(&self, handle: u16) -> Option<&HeapBlock> {
        self.blocks.get(&handle)
    }

    pub fn block_count(&self) -> usize {
        self.blocks.len()
    }
}

/// Case-insensitive Windows `.INI` file representation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IniFile {
    sections: BTreeMap<String, (String, BTreeMap<String, (String, String)>)>,
}

impl IniFile {
    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        let sec_key = section.to_ascii_lowercase();
        let entry_key = key.to_ascii_lowercase();
        self.sections
            .get(&sec_key)
            .and_then(|(_, map)| map.get(&entry_key))
            .map(|(_, v)| v.as_str())
    }

    pub fn set(&mut self, section: &str, key: &str, value: Option<&str>) {
        let sec_key = section.to_ascii_lowercase();
        let entry_key = key.to_ascii_lowercase();
        match value {
            Some(val) => {
                let (_, map) = self
                    .sections
                    .entry(sec_key)
                    .or_insert_with(|| (section.to_string(), BTreeMap::new()));
                map.insert(entry_key, (key.to_string(), val.to_string()));
            }
            None => {
                if let Some((_, map)) = self.sections.get_mut(&sec_key) {
                    map.remove(&entry_key);
                }
            }
        }
    }

    pub fn section_entries(&self, section: &str) -> Vec<(String, String)> {
        let sec_key = section.to_ascii_lowercase();
        self.sections
            .get(&sec_key)
            .map(|(_, map)| {
                map.values()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn render(&self) -> String {
        let mut out = String::new();
        for (sec_name, map) in self.sections.values() {
            out.push('[');
            out.push_str(sec_name);
            out.push_str("]\r\n");
            for (k, v) in map.values() {
                out.push_str(k);
                out.push('=');
                out.push_str(v);
                out.push_str("\r\n");
            }
            out.push_str("\r\n");
        }
        out
    }

    pub fn parse_from_text(text: &str) -> Self {
        let mut ini = Self::default();
        let mut current_section = String::new();
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                current_section = line[1..line.len() - 1].trim().to_string();
            } else if let Some((k, v)) = line.split_once('=') {
                if !current_section.is_empty() {
                    ini.set(&current_section, k.trim(), Some(v.trim()));
                }
            }
        }
        ini
    }
}

/// Active DDE conversation tracked by `DdeBroker`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DdeConversation {
    pub id: u32,
    pub client_task: u16,
    pub server_task: u16,
    pub application: String,
    pub topic: String,
    pub active: bool,
    pub message_log: Vec<(u16, String)>,
    pub executed_commands: Vec<String>,
    pub data_items: BTreeMap<String, Vec<u8>>,
}

/// Win16 DDE (`WM_DDE_INITIATE` / `EXECUTE` / `DATA` / `TERMINATE`) broker.
#[derive(Debug, Clone, Default)]
pub struct DdeBroker {
    next_conv_id: u32,
    servers: BTreeMap<(String, String), u16>,
    conversations: BTreeMap<u32, DdeConversation>,
}

impl DdeBroker {
    pub fn register_server(&mut self, application: &str, topic: &str, server_task: u16) {
        self.servers.insert(
            (
                application.to_ascii_uppercase(),
                topic.to_ascii_uppercase(),
            ),
            server_task,
        );
    }

    pub fn initiate(
        &mut self,
        client_task: u16,
        application: &str,
        topic: &str,
    ) -> Result<u32, String> {
        let app_key = application.to_ascii_uppercase();
        let topic_key = topic.to_ascii_uppercase();
        let &server_task = self
            .servers
            .get(&(app_key.clone(), topic_key.clone()))
            .ok_or_else(|| format!("No DDE server registered for {app_key}|{topic_key}"))?;

        self.next_conv_id += 1;
        let id = self.next_conv_id;
        let conv = DdeConversation {
            id,
            client_task,
            server_task,
            application: app_key,
            topic: topic_key,
            active: true,
            message_log: vec![
                (
                    dde_msg::WM_DDE_INITIATE,
                    format!("{application}|{topic}"),
                ),
                (dde_msg::WM_DDE_ACK, "ACK".to_string()),
            ],
            executed_commands: Vec::new(),
            data_items: BTreeMap::new(),
        };
        self.conversations.insert(id, conv);
        Ok(id)
    }

    pub fn execute(&mut self, conv_id: u32, command: &str) -> Result<(), String> {
        let conv = self
            .conversations
            .get_mut(&conv_id)
            .ok_or_else(|| format!("Unknown DDE conversation {conv_id}"))?;
        if !conv.active {
            return Err(format!("DDE conversation {conv_id} is terminated"));
        }
        conv.executed_commands.push(command.to_string());
        conv.message_log
            .push((dde_msg::WM_DDE_EXECUTE, command.to_string()));
        conv.message_log
            .push((dde_msg::WM_DDE_ACK, "ACK".to_string()));
        Ok(())
    }

    pub fn send_data(&mut self, conv_id: u32, item: &str, payload: Vec<u8>) -> Result<(), String> {
        let conv = self
            .conversations
            .get_mut(&conv_id)
            .ok_or_else(|| format!("Unknown DDE conversation {conv_id}"))?;
        if !conv.active {
            return Err(format!("DDE conversation {conv_id} is terminated"));
        }
        conv.data_items.insert(item.to_ascii_uppercase(), payload);
        conv.message_log
            .push((dde_msg::WM_DDE_DATA, item.to_ascii_uppercase()));
        Ok(())
    }

    pub fn request_data(&self, conv_id: u32, item: &str) -> Result<&[u8], String> {
        let conv = self
            .conversations
            .get(&conv_id)
            .ok_or_else(|| format!("Unknown DDE conversation {conv_id}"))?;
        conv.data_items
            .get(&item.to_ascii_uppercase())
            .map(Vec::as_slice)
            .ok_or_else(|| format!("DDE item not found: {item}"))
    }

    pub fn terminate(&mut self, conv_id: u32) -> Result<(), String> {
        let conv = self
            .conversations
            .get_mut(&conv_id)
            .ok_or_else(|| format!("Unknown DDE conversation {conv_id}"))?;
        conv.active = false;
        conv.message_log
            .push((dde_msg::WM_DDE_TERMINATE, "TERMINATE".to_string()));
        Ok(())
    }

    pub fn conversation(&self, conv_id: u32) -> Option<&DdeConversation> {
        self.conversations.get(&conv_id)
    }
}

/// OLE protocol generation supported by Windows 3.1 / 3.11.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OleVersion {
    Ole10,
    Ole20,
}

/// Registered OLE 1.0 / 2.0 server entry (comparable to `REG.DAT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OleServerEntry {
    pub class_id: String,
    pub prog_id: String,
    pub friendly_name: String,
    pub server_exe: String,
    pub version: OleVersion,
    pub verbs: Vec<String>,
    pub active_objects: u32,
}

/// OLE 1.0 / 2.0 server registration table.
#[derive(Debug, Clone, Default)]
pub struct OleServerTable {
    entries: BTreeMap<String, OleServerEntry>,
}

impl OleServerTable {
    pub fn register_server(&mut self, entry: OleServerEntry) {
        let key = entry.prog_id.to_ascii_uppercase();
        self.entries.insert(key, entry);
    }

    pub fn lookup_prog_id(&self, prog_id: &str) -> Option<&OleServerEntry> {
        self.entries.get(&prog_id.to_ascii_uppercase())
    }

    pub fn lookup_class_id(&self, class_id: &str) -> Option<&OleServerEntry> {
        self.entries
            .values()
            .find(|e| e.class_id.eq_ignore_ascii_case(class_id))
    }

    pub fn activate_object(&mut self, prog_id: &str) -> Result<u32, String> {
        let entry = self
            .entries
            .get_mut(&prog_id.to_ascii_uppercase())
            .ok_or_else(|| format!("OLE server not registered: {prog_id}"))?;
        entry.active_objects += 1;
        Ok(entry.active_objects)
    }

    pub fn release_object(&mut self, prog_id: &str) -> Result<u32, String> {
        let entry = self
            .entries
            .get_mut(&prog_id.to_ascii_uppercase())
            .ok_or_else(|| format!("OLE server not registered: {prog_id}"))?;
        entry.active_objects = entry.active_objects.saturating_sub(1);
        Ok(entry.active_objects)
    }

    pub fn list(&self) -> Vec<&OleServerEntry> {
        self.entries.values().collect()
    }
}

/// Unified Windows 3.0 / 3.1 / 3.11 16-bit protected-mode kernel (`KRNL286` / `KRNL386`).
#[derive(Debug, Clone)]
pub struct Kernel16 {
    version: Win3xVersion,
    mode: KernelMode,
    next_hmodule: u16,
    next_selector: u16,
    next_htask: u16,
    modules: BTreeMap<u16, NeModule>,
    tasks: BTreeMap<u16, CooperativeTask>,
    run_queue: VecDeque<u16>,
    current_task: Option<u16>,
    pub global_heap: SegmentedHeap,
    pub local_heap: SegmentedHeap,
    ini_files: BTreeMap<String, IniFile>,
    pub dde: DdeBroker,
    pub ole: OleServerTable,
    real_ms_binaries_loaded: usize,
}

impl Kernel16 {
    /// Initializes `KRNL286.EXE` or `KRNL386.EXE` with default profiles, core
    /// Rust-native NE modules, and OLE 1.0/2.0 registrations.
    pub fn new(version: Win3xVersion, mode: KernelMode) -> Self {
        let mut kernel = Self {
            version,
            mode,
            next_hmodule: 0x0100,
            next_selector: 0x0087,
            next_htask: 0x0200,
            modules: BTreeMap::new(),
            tasks: BTreeMap::new(),
            run_queue: VecDeque::new(),
            current_task: None,
            global_heap: SegmentedHeap::new(0x0010_0000, 0x0010),
            local_heap: SegmentedHeap::new(0x0000_1000, 0x0008),
            ini_files: BTreeMap::new(),
            dde: DdeBroker::default(),
            ole: OleServerTable::default(),
            real_ms_binaries_loaded: 0,
        };

        kernel.seed_default_ini_files();
        kernel.seed_core_ne_modules();
        kernel.seed_default_ole_servers();
        kernel
    }

    pub fn version(&self) -> Win3xVersion {
        self.version
    }

    pub fn mode(&self) -> KernelMode {
        self.mode
    }

    pub fn real_ms_binaries_loaded(&self) -> usize {
        self.real_ms_binaries_loaded
    }

    /// Registers a 100% Rust-native builtin NE module (0 real MS binaries loaded).
    pub fn register_builtin_ne_module(
        &mut self,
        name: &str,
        description: &str,
        is_dll: bool,
        imports: Vec<String>,
        exports: Vec<NeExport>,
    ) -> u16 {
        let upper = name.to_ascii_uppercase();
        if let Some(existing) = self
            .modules
            .values_mut()
            .find(|m| m.name.eq_ignore_ascii_case(&upper))
        {
            existing.ref_count += 1;
            return existing.hmodule;
        }
        let hmodule = self.alloc_hmodule();
        let code_sel = self.alloc_selector();
        let data_sel = self.alloc_selector();
        let module = NeModule {
            hmodule,
            name: upper,
            description: description.to_string(),
            is_dll,
            ref_count: 1,
            expected_win_ver: self.version.expected_win_ver_word(),
            entry_cs: 1,
            entry_ip: 0,
            segments: vec![
                NeSegmentEntry {
                    index: 1,
                    selector: code_sel,
                    file_offset: 0,
                    length: 4096,
                    flags: ne_seg_flags::MOVEABLE | ne_seg_flags::PRELOAD | ne_seg_flags::DISCARDABLE,
                    min_alloc: 4096,
                    loaded: true,
                    discarded: false,
                    data: Vec::new(),
                },
                NeSegmentEntry {
                    index: 2,
                    selector: data_sel,
                    file_offset: 0,
                    length: 4096,
                    flags: ne_seg_flags::DATA | ne_seg_flags::MOVEABLE | ne_seg_flags::PRELOAD,
                    min_alloc: 4096,
                    loaded: true,
                    discarded: false,
                    data: Vec::new(),
                },
            ],
            imports,
            exports,
            rust_native_builtin: true,
        };
        self.modules.insert(hmodule, module);
        hmodule
    }

    /// Parses and loads a synthetic 16-bit NE image into the module/segment table.
    pub fn load_ne_image(
        &mut self,
        name: &str,
        bytes: &[u8],
        exports: Vec<NeExport>,
    ) -> Result<u16, String> {
        let (info, mut segments) = parse_ne_header(bytes)?;
        for seg in &mut segments {
            seg.selector = self.alloc_selector();
        }
        let hmodule = self.alloc_hmodule();
        let module = NeModule {
            hmodule,
            name: name.to_ascii_uppercase(),
            description: format!("NE v{}.{}", info.linker_major, info.linker_minor),
            is_dll: info.is_dll,
            ref_count: 1,
            expected_win_ver: info.expected_win_ver,
            entry_cs: info.entry_cs,
            entry_ip: info.entry_ip,
            segments,
            imports: Vec::new(),
            exports,
            rust_native_builtin: true,
        };
        self.modules.insert(hmodule, module);
        Ok(hmodule)
    }

    pub fn get_module(&self, hmodule: u16) -> Option<&NeModule> {
        self.modules.get(&hmodule)
    }

    pub fn find_module_by_name(&self, name: &str) -> Option<&NeModule> {
        self.modules
            .values()
            .find(|m| m.name.eq_ignore_ascii_case(name))
    }

    pub fn modules(&self) -> &BTreeMap<u16, NeModule> {
        &self.modules
    }

    /// Creates a new cooperative Win16 task.
    pub fn create_task(&mut self, name: &str, hmodule: u16) -> u16 {
        let htask = self.next_htask;
        self.next_htask = self.next_htask.wrapping_add(4);
        let initial_state = if self.current_task.is_none() {
            self.current_task = Some(htask);
            TaskState::Running
        } else {
            self.run_queue.push_back(htask);
            TaskState::Ready
        };
        self.tasks.insert(
            htask,
            CooperativeTask {
                htask,
                hmodule,
                name: name.to_ascii_uppercase(),
                state: initial_state,
                event_count: 0,
                msg_queue: VecDeque::new(),
                yield_count: 0,
            },
        );
        htask
    }

    pub fn current_task(&self) -> Option<u16> {
        self.current_task
    }

    pub fn task(&self, htask: u16) -> Option<&CooperativeTask> {
        self.tasks.get(&htask)
    }

    /// Cooperative `Yield()`: gives up the CPU to the next ready task.
    pub fn yield_task(&mut self) -> Option<u16> {
        if let Some(cur) = self.current_task {
            if let Some(task) = self.tasks.get_mut(&cur) {
                task.yield_count += 1;
                if task.state == TaskState::Running {
                    task.state = TaskState::Ready;
                    self.run_queue.push_back(cur);
                }
            }
        }
        self.schedule_next()
    }

    /// Cooperative `DirectedYield(htask)`: transfers control directly to `target`.
    pub fn directed_yield(&mut self, target: u16) -> Result<u16, String> {
        if !self.tasks.contains_key(&target) {
            return Err(format!("Unknown task {target:#x}"));
        }
        if let Some(cur) = self.current_task {
            if cur != target {
                if let Some(t) = self.tasks.get_mut(&cur) {
                    t.yield_count += 1;
                    if t.state == TaskState::Running {
                        t.state = TaskState::Ready;
                        self.run_queue.push_back(cur);
                    }
                }
            }
        }
        self.run_queue.retain(|&id| id != target);
        if let Some(t) = self.tasks.get_mut(&target) {
            if t.state == TaskState::Terminated {
                return Err(format!("Task {target:#x} is terminated"));
            }
            t.state = TaskState::Running;
        }
        self.current_task = Some(target);
        Ok(target)
    }

    /// Cooperative `WaitEvent(htask)`: consumes one pending event or blocks the task until signaled.
    pub fn wait_event(&mut self, htask: u16) -> Result<bool, String> {
        let task = self
            .tasks
            .get_mut(&htask)
            .ok_or_else(|| format!("Unknown task {htask:#x}"))?;
        if task.event_count > 0 {
            task.event_count -= 1;
            return Ok(true);
        }
        task.state = TaskState::WaitingEvent;
        if self.current_task == Some(htask) {
            self.current_task = None;
            self.schedule_next();
        }
        Ok(false)
    }

    /// Signals a task's event counter and wakes it if blocked in `WaitEvent`.
    pub fn post_event(&mut self, htask: u16) -> Result<(), String> {
        let task = self
            .tasks
            .get_mut(&htask)
            .ok_or_else(|| format!("Unknown task {htask:#x}"))?;
        task.event_count += 1;
        if task.state == TaskState::WaitingEvent {
            task.state = TaskState::Ready;
            self.run_queue.push_back(htask);
        }
        Ok(())
    }

    /// Win16 `PostAppMessage`: posts a message into a task's queue and signals an event.
    pub fn post_app_message(
        &mut self,
        htask: u16,
        hwnd: u16,
        msg: u16,
        wparam: u16,
        lparam: u32,
    ) -> Result<(), String> {
        let task = self
            .tasks
            .get_mut(&htask)
            .ok_or_else(|| format!("Unknown task {htask:#x}"))?;
        task.msg_queue.push_back(AppMessage {
            hwnd,
            msg,
            wparam,
            lparam,
        });
        self.post_event(htask)
    }

    /// Pops the next queued `AppMessage` for `htask`.
    pub fn get_app_message(&mut self, htask: u16) -> Option<AppMessage> {
        self.tasks.get_mut(&htask)?.msg_queue.pop_front()
    }

    /// Terminates a cooperative task and reschedules if it was running.
    pub fn terminate_task(&mut self, htask: u16) {
        if let Some(t) = self.tasks.get_mut(&htask) {
            t.state = TaskState::Terminated;
        }
        self.run_queue.retain(|&id| id != htask);
        if self.current_task == Some(htask) {
            self.current_task = None;
            self.schedule_next();
        }
    }

    /// `GetProfileString` (reads `WIN.INI`).
    pub fn get_profile_string(&self, section: &str, key: &str, default: &str) -> String {
        self.get_private_profile_string("WIN.INI", section, key, default)
    }

    /// `WriteProfileString` (writes `WIN.INI`).
    pub fn write_profile_string(&mut self, section: &str, key: &str, value: Option<&str>) {
        self.write_private_profile_string("WIN.INI", section, key, value);
    }

    /// `GetPrivateProfileString` (reads `SYSTEM.INI`, `WIN.INI`, or any named `.INI`).
    pub fn get_private_profile_string(
        &self,
        filename: &str,
        section: &str,
        key: &str,
        default: &str,
    ) -> String {
        let key_name = filename.to_ascii_uppercase();
        self.ini_files
            .get(&key_name)
            .and_then(|ini| ini.get(section, key))
            .map(str::to_string)
            .unwrap_or_else(|| default.to_string())
    }

    /// `WritePrivateProfileString` (writes `SYSTEM.INI`, `WIN.INI`, or any named `.INI`).
    pub fn write_private_profile_string(
        &mut self,
        filename: &str,
        section: &str,
        key: &str,
        value: Option<&str>,
    ) {
        let key_name = filename.to_ascii_uppercase();
        self.ini_files
            .entry(key_name)
            .or_default()
            .set(section, key, value);
    }

    pub fn render_ini(&self, filename: &str) -> String {
        self.ini_files
            .get(&filename.to_ascii_uppercase())
            .map(IniFile::render)
            .unwrap_or_default()
    }

    pub fn replace_ini_from_text(&mut self, filename: &str, text: &str) {
        self.ini_files
            .insert(filename.to_ascii_uppercase(), IniFile::parse_from_text(text));
    }

    fn schedule_next(&mut self) -> Option<u16> {
        while let Some(next) = self.run_queue.pop_front() {
            if let Some(t) = self.tasks.get_mut(&next) {
                if t.state == TaskState::Ready {
                    t.state = TaskState::Running;
                    self.current_task = Some(next);
                    return Some(next);
                }
            }
        }
        self.current_task = None;
        None
    }

    fn alloc_hmodule(&mut self) -> u16 {
        let h = self.next_hmodule;
        self.next_hmodule = self.next_hmodule.wrapping_add(2);
        h
    }

    fn alloc_selector(&mut self) -> u16 {
        let s = self.next_selector;
        self.next_selector = self.next_selector.wrapping_add(8);
        s
    }

    fn seed_default_ini_files(&mut self) {
        self.write_profile_string("windows", "load", Some(""));
        self.write_profile_string("windows", "run", Some(""));
        self.write_profile_string("windows", "Beep", Some("yes"));
        self.write_profile_string("windows", "Spooler", Some("yes"));
        self.write_profile_string("Desktop", "Pattern", Some("(None)"));
        self.write_profile_string("Desktop", "Wallpaper", Some("(None)"));
        self.write_profile_string("Desktop", "GridGranularity", Some("0"));
        self.write_profile_string("Extensions", "txt", Some("notepad.exe ^.txt"));
        self.write_profile_string("Extensions", "wri", Some("write.exe ^.wri"));
        self.write_profile_string("Extensions", "bmp", Some("pbrush.exe ^.bmp"));
        self.write_profile_string("Extensions", "pif", Some("pifedit.exe ^.pif"));

        self.write_private_profile_string("SYSTEM.INI", "boot", "shell", Some("progman.exe"));
        self.write_private_profile_string("SYSTEM.INI", "boot", "system.drv", Some("system.drv"));
        self.write_private_profile_string("SYSTEM.INI", "boot", "display.drv", Some("vga.drv"));
        self.write_private_profile_string("SYSTEM.INI", "boot", "mouse.drv", Some("mouse.drv"));
        self.write_private_profile_string(
            "SYSTEM.INI",
            "boot",
            "kernel",
            Some(self.mode.kernel_binary_name()),
        );
        match self.mode {
            KernelMode::Enhanced386 => {
                self.write_private_profile_string("SYSTEM.INI", "386Enh", "32BitDiskAccess", Some("off"));
                self.write_private_profile_string("SYSTEM.INI", "386Enh", "Paging", Some("on"));
                self.write_private_profile_string("SYSTEM.INI", "386Enh", "MinTimeSlice", Some("20"));
                self.write_private_profile_string("SYSTEM.INI", "386Enh", "WinTimeslice", Some("100,50"));
            }
            KernelMode::Standard286 => {
                self.write_private_profile_string("SYSTEM.INI", "standard", "Stacks", Some("12"));
                self.write_private_profile_string("SYSTEM.INI", "standard", "StackSize", Some("384"));
            }
        }
    }

    fn seed_core_ne_modules(&mut self) {
        let kernel_name = self.mode.kernel_binary_name();
        self.register_builtin_ne_module(
            "KERNEL",
            kernel_name,
            true,
            Vec::new(),
            vec![
                NeExport {
                    ordinal: 15,
                    name: "GLOBALALLOC".to_string(),
                    segment: 1,
                    offset: 0x0010,
                },
                NeExport {
                    ordinal: 18,
                    name: "GLOBALLOCK".to_string(),
                    segment: 1,
                    offset: 0x0020,
                },
                NeExport {
                    ordinal: 29,
                    name: "YIELD".to_string(),
                    segment: 1,
                    offset: 0x0030,
                },
                NeExport {
                    ordinal: 30,
                    name: "WAITEVENT".to_string(),
                    segment: 1,
                    offset: 0x0040,
                },
                NeExport {
                    ordinal: 58,
                    name: "GETPROFILESTRING".to_string(),
                    segment: 1,
                    offset: 0x0050,
                },
                NeExport {
                    ordinal: 59,
                    name: "WRITEPROFILESTRING".to_string(),
                    segment: 1,
                    offset: 0x0060,
                },
            ],
        );
        self.register_builtin_ne_module(
            "USER",
            "USER.EXE (Rust native)",
            true,
            vec!["KERNEL".to_string()],
            vec![
                NeExport {
                    ordinal: 116,
                    name: "POSTAPPMESSAGE".to_string(),
                    segment: 1,
                    offset: 0x0010,
                },
            ],
        );
        self.register_builtin_ne_module(
            "GDI",
            "GDI.EXE (Rust native)",
            true,
            vec!["KERNEL".to_string()],
            Vec::new(),
        );
    }

    fn seed_default_ole_servers(&mut self) {
        let ole1_servers = [
            ("PBrush", "Paintbrush Picture", "PBRUSH.EXE", vec!["Edit", "Open"]),
            ("SoundRec", "Sound", "SOUNDREC.EXE", vec!["Play", "Edit"]),
            ("MPlayer", "Media Clip", "MPLAYER.EXE", vec!["Play", "Edit"]),
            ("Package", "Package", "PACKAGER.EXE", vec!["Activate Contents", "Edit Package"]),
        ];
        for (prog_id, friendly, exe, verbs) in ole1_servers {
            self.ole.register_server(OleServerEntry {
                class_id: format!("OLE1:{prog_id}"),
                prog_id: prog_id.to_string(),
                friendly_name: friendly.to_string(),
                server_exe: exe.to_string(),
                version: OleVersion::Ole10,
                verbs: verbs.into_iter().map(str::to_string).collect(),
                active_objects: 0,
            });
        }
        if matches!(self.version, Win3xVersion::Win31 | Win3xVersion::Win311) {
            self.ole.register_server(OleServerEntry {
                class_id: "{0003000A-0000-0000-C000-000000000046}".to_string(),
                prog_id: "Paint.Picture".to_string(),
                friendly_name: "Bitmap Image (OLE 2.0)".to_string(),
                server_exe: "PBRUSH.EXE".to_string(),
                version: OleVersion::Ole20,
                verbs: vec!["Edit".to_string(), "Open".to_string()],
                active_objects: 0,
            });
        }
    }
}
