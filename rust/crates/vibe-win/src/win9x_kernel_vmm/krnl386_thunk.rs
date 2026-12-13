//! Win9x 16-bit/32-bit KRNL386.EXE selector heap, flat thunk layer (MapLS/UnMapLS),
//! KERNEL32.DLL Win9x APIs (GetVersionExA, Toolhelp32), SYSTEM.DAT/USER.DAT registry,
//! and WIN.INI / SYSTEM.INI / AUTOEXEC.BAT / CONFIG.SYS parser/store.

use std::collections::BTreeMap;

use super::vmm32::Win9xEdition;

/// Win16 GlobalAlloc flags.
pub const GMEM_FIXED: u32 = 0x0000;
pub const GMEM_MOVEABLE: u32 = 0x0002;
pub const GMEM_ZEROINIT: u32 = 0x0040;
pub const GMEM_SHARE: u32 = 0x2000;

/// Win32 GetVersionExA platform identifier for Windows 95/98/ME.
pub const VER_PLATFORM_WIN32_WINDOWS: u32 = 1;

/// Toolhelp32 snapshot flags.
pub const TH32CS_SNAPHEAPLIST: u32 = 0x0000_0001;
pub const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
pub const TH32CS_SNAPTHREAD: u32 = 0x0000_0004;
pub const TH32CS_SNAPMODULE: u32 = 0x0000_0008;

/// 16:16 segmented far pointer produced by MapLS or KRNL386 selector allocation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SegmentedPtr {
    pub selector: u16,
    pub offset: u16,
}

impl SegmentedPtr {
    pub fn to_u32(self) -> u32 {
        (u32::from(self.selector) << 16) | u32::from(self.offset)
    }

    pub fn from_u32(packed: u32) -> Self {
        Self {
            selector: (packed >> 16) as u16,
            offset: (packed & 0xFFFF) as u16,
        }
    }
}

/// 16-bit global memory block allocated through KRNL386.EXE.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GlobalSelectorBlock {
    pub handle: u16,
    pub selector: u16,
    pub linear_base: u32,
    pub flags: u32,
    pub lock_count: u32,
    pub data: Vec<u8>,
}

/// 16-bit local heap block inside the task's 64 KiB DS segment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalHeapBlock {
    pub handle: u16,
    pub offset: u16,
    pub lock_count: u32,
    pub data: Vec<u8>,
}

/// Flat thunk descriptor created by MapLS and released by UnMapLS.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlatThunkMapping {
    pub selector: u16,
    pub linear_addr: u32,
    pub limit: u32,
    pub ref_count: u32,
}

/// KRNL386.EXE 16-bit selector heap + flat thunk selector table.
#[derive(Debug, Clone)]
pub struct Krnl386ThunkLayer {
    /// Next ring-3 LDT selector index (step by 8, TI=1, RPL=3 -> low 3 bits = 0b111).
    next_selector: u16,
    next_linear_addr: u32,
    next_local_handle: u16,
    next_local_offset: u16,
    pub global_blocks: BTreeMap<u16, GlobalSelectorBlock>,
    pub local_blocks: BTreeMap<u16, LocalHeapBlock>,
    pub flat_thunks: BTreeMap<u16, FlatThunkMapping>,
    pub map_ls_calls: u64,
    pub unmap_ls_calls: u64,
}

impl Default for Krnl386ThunkLayer {
    fn default() -> Self {
        Self::new()
    }
}

impl Krnl386ThunkLayer {
    pub fn new() -> Self {
        Self {
            next_selector: 0x1007,
            next_linear_addr: 0x8001_0000,
            next_local_handle: 0x0010,
            next_local_offset: 0x0100,
            global_blocks: BTreeMap::new(),
            local_blocks: BTreeMap::new(),
            flat_thunks: BTreeMap::new(),
            map_ls_calls: 0,
            unmap_ls_calls: 0,
        }
    }

    fn alloc_ldt_selector(&mut self) -> u16 {
        let sel = self.next_selector;
        self.next_selector = self.next_selector.wrapping_add(8);
        if self.next_selector < 0x1007 {
            self.next_selector = 0x1007;
        }
        sel
    }

    /// KRNL386 GlobalAlloc: allocates a 16-bit selector-backed global memory block.
    pub fn global_alloc(&mut self, flags: u32, size: usize) -> u16 {
        let selector = self.alloc_ldt_selector();
        let linear_base = self.next_linear_addr;
        let aligned = ((size.max(16) + 15) & !15) as u32;
        self.next_linear_addr = self.next_linear_addr.wrapping_add(aligned);
        let fill = if (flags & GMEM_ZEROINIT) != 0 {
            0u8
        } else {
            0xCCu8
        };
        let block = GlobalSelectorBlock {
            handle: selector,
            selector,
            linear_base,
            flags,
            lock_count: if (flags & GMEM_MOVEABLE) == 0 { 1 } else { 0 },
            data: vec![fill; size],
        };
        self.global_blocks.insert(selector, block);
        selector
    }

    /// KRNL386 GlobalLock: increments lock count and returns 16:16 segmented pointer + linear base.
    pub fn global_lock(&mut self, handle: u16) -> Option<(SegmentedPtr, u32)> {
        let block = self.global_blocks.get_mut(&handle)?;
        block.lock_count += 1;
        Some((
            SegmentedPtr {
                selector: block.selector,
                offset: 0,
            },
            block.linear_base,
        ))
    }

    pub fn global_unlock(&mut self, handle: u16) -> bool {
        if let Some(block) = self.global_blocks.get_mut(&handle) {
            if block.lock_count > 0 {
                block.lock_count -= 1;
            }
            true
        } else {
            false
        }
    }

    pub fn global_size(&self, handle: u16) -> Option<usize> {
        self.global_blocks.get(&handle).map(|b| b.data.len())
    }

    pub fn global_write(&mut self, handle: u16, offset: usize, bytes: &[u8]) -> Result<(), String> {
        let block = self
            .global_blocks
            .get_mut(&handle)
            .ok_or_else(|| format!("Invalid GlobalAlloc handle {:#06X}", handle))?;
        if offset + bytes.len() > block.data.len() {
            return Err("Global selector write out of bounds".to_string());
        }
        block.data[offset..offset + bytes.len()].copy_from_slice(bytes);
        Ok(())
    }

    pub fn global_read(&self, handle: u16, offset: usize, len: usize) -> Result<&[u8], String> {
        let block = self
            .global_blocks
            .get(&handle)
            .ok_or_else(|| format!("Invalid GlobalAlloc handle {:#06X}", handle))?;
        if offset + len > block.data.len() {
            return Err("Global selector read out of bounds".to_string());
        }
        Ok(&block.data[offset..offset + len])
    }

    pub fn global_free(&mut self, handle: u16) -> bool {
        self.global_blocks.remove(&handle).is_some()
    }

    /// KRNL386 LocalAlloc: allocates inside the 64 KiB local heap.
    pub fn local_alloc(&mut self, flags: u32, size: usize) -> Result<u16, String> {
        let used: usize = self.local_blocks.values().map(|b| b.data.len()).sum();
        if used + size > 65_536 {
            return Err("KRNL386 64KB local heap exhausted".to_string());
        }
        let handle = self.next_local_handle;
        self.next_local_handle = self.next_local_handle.wrapping_add(4);
        let offset = self.next_local_offset;
        self.next_local_offset = self.next_local_offset.saturating_add(size as u16);
        let fill = if (flags & GMEM_ZEROINIT) != 0 {
            0u8
        } else {
            0xCDu8
        };
        self.local_blocks.insert(
            handle,
            LocalHeapBlock {
                handle,
                offset,
                lock_count: 0,
                data: vec![fill; size],
            },
        );
        Ok(handle)
    }

    pub fn local_lock(&mut self, handle: u16) -> Option<u16> {
        let block = self.local_blocks.get_mut(&handle)?;
        block.lock_count += 1;
        Some(block.offset)
    }

    pub fn local_unlock(&mut self, handle: u16) -> bool {
        if let Some(block) = self.local_blocks.get_mut(&handle) {
            if block.lock_count > 0 {
                block.lock_count -= 1;
            }
            true
        } else {
            false
        }
    }

    pub fn local_free(&mut self, handle: u16) -> bool {
        self.local_blocks.remove(&handle).is_some()
    }

    /// KERNEL32 MapLS: maps a 32-bit flat linear pointer to a 16:16 segmented pointer.
    pub fn map_ls(&mut self, linear_addr: u32) -> u32 {
        self.map_ls_calls += 1;
        if linear_addr == 0 {
            return 0;
        }
        for mapping in self.flat_thunks.values_mut() {
            if linear_addr >= mapping.linear_addr
                && linear_addr < mapping.linear_addr.saturating_add(mapping.limit)
            {
                mapping.ref_count += 1;
                let offset = (linear_addr - mapping.linear_addr) as u16;
                return SegmentedPtr {
                    selector: mapping.selector,
                    offset,
                }
                .to_u32();
            }
        }
        let selector = self.alloc_ldt_selector();
        self.flat_thunks.insert(
            selector,
            FlatThunkMapping {
                selector,
                linear_addr,
                limit: 0xFFFF,
                ref_count: 1,
            },
        );
        SegmentedPtr {
            selector,
            offset: 0,
        }
        .to_u32()
    }

    /// KERNEL32 UnMapLS: releases a 16:16 flat thunk pointer created by MapLS.
    pub fn unmap_ls(&mut self, seg_ptr: u32) -> bool {
        self.unmap_ls_calls += 1;
        let ptr = SegmentedPtr::from_u32(seg_ptr);
        let remove = if let Some(mapping) = self.flat_thunks.get_mut(&ptr.selector) {
            if mapping.ref_count > 1 {
                mapping.ref_count -= 1;
                false
            } else {
                true
            }
        } else {
            return false;
        };
        if remove {
            self.flat_thunks.remove(&ptr.selector);
        }
        true
    }

    /// KERNEL32 MapSL: translates a 16:16 segmented pointer back into a 32-bit flat linear address.
    pub fn map_sl(&self, seg_ptr: u32) -> Option<u32> {
        let ptr = SegmentedPtr::from_u32(seg_ptr);
        if let Some(mapping) = self.flat_thunks.get(&ptr.selector) {
            return Some(mapping.linear_addr.wrapping_add(u32::from(ptr.offset)));
        }
        if let Some(block) = self.global_blocks.get(&ptr.selector) {
            return Some(block.linear_base.wrapping_add(u32::from(ptr.offset)));
        }
        None
    }
}

/// Win32 OSVERSIONINFOA returned by KERNEL32!GetVersionExA.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OsVersionInfoA {
    pub dw_os_version_info_size: u32,
    pub dw_major_version: u32,
    pub dw_minor_version: u32,
    pub dw_build_number: u32,
    pub dw_platform_id: u32,
    pub sz_csd_version: String,
}

impl OsVersionInfoA {
    pub fn for_edition(edition: Win9xEdition) -> Self {
        let (major, minor, build) = edition.version_tuple();
        Self {
            dw_os_version_info_size: 148,
            dw_major_version: major,
            dw_minor_version: minor,
            dw_build_number: build,
            dw_platform_id: VER_PLATFORM_WIN32_WINDOWS,
            sz_csd_version: edition.csd_version().to_string(),
        }
    }

    pub fn version_string(&self) -> String {
        format!(
            "{}.{}.{}",
            self.dw_major_version, self.dw_minor_version, self.dw_build_number
        )
    }
}

/// Win32 PROCESSENTRY32 structure for Toolhelp32 enumeration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessEntry32 {
    pub dw_size: u32,
    pub cnt_usage: u32,
    pub th32_process_id: u32,
    pub th32_default_heap_id: u32,
    pub th32_module_id: u32,
    pub cnt_threads: u32,
    pub th32_parent_process_id: u32,
    pub pc_pri_class_base: i32,
    pub sz_exe_file: String,
    pub is_win16: bool,
    pub rust_native: bool,
}

#[derive(Debug, Clone)]
struct ToolhelpSnapshot {
    flags: u32,
    processes: Vec<ProcessEntry32>,
    cursor: usize,
}

/// KERNEL32.DLL Win9x process table and Toolhelp32 snapshot manager.
#[derive(Debug, Clone)]
pub struct Kernel32Win9x {
    pub edition: Win9xEdition,
    next_pid: u32,
    next_snapshot_handle: u32,
    processes: BTreeMap<u32, ProcessEntry32>,
    snapshots: BTreeMap<u32, ToolhelpSnapshot>,
}

impl Kernel32Win9x {
    pub fn new(edition: Win9xEdition) -> Self {
        Self {
            edition,
            next_pid: 0xFFFC_1001,
            next_snapshot_handle: 0x0000_0400,
            processes: BTreeMap::new(),
            snapshots: BTreeMap::new(),
        }
    }

    /// KERNEL32!GetVersionExA.
    pub fn get_version_ex_a(&self) -> OsVersionInfoA {
        OsVersionInfoA::for_edition(self.edition)
    }

    /// Registers a running Rust-emulated Win9x process in the Toolhelp32 table.
    pub fn register_process(
        &mut self,
        exe_name: &str,
        parent_pid: u32,
        threads: u32,
        is_win16: bool,
    ) -> u32 {
        let pid = self.next_pid;
        self.next_pid = self.next_pid.wrapping_add(0x100);
        let entry = ProcessEntry32 {
            dw_size: 296,
            cnt_usage: 1,
            th32_process_id: pid,
            th32_default_heap_id: 0,
            th32_module_id: pid & 0xFFFF,
            cnt_threads: threads,
            th32_parent_process_id: parent_pid,
            pc_pri_class_base: 8,
            sz_exe_file: exe_name.to_string(),
            is_win16,
            rust_native: true,
        };
        self.processes.insert(pid, entry);
        pid
    }

    /// KERNEL32!CreateToolhelp32Snapshot.
    pub fn create_toolhelp32_snapshot(&mut self, flags: u32, _th32_process_id: u32) -> u32 {
        let handle = self.next_snapshot_handle;
        self.next_snapshot_handle += 4;
        let processes = if (flags & TH32CS_SNAPPROCESS) != 0 {
            self.processes.values().cloned().collect()
        } else {
            Vec::new()
        };
        self.snapshots.insert(
            handle,
            ToolhelpSnapshot {
                flags,
                processes,
                cursor: 0,
            },
        );
        handle
    }

    /// KERNEL32!Process32First.
    pub fn process32_first(&mut self, snapshot_handle: u32) -> Option<ProcessEntry32> {
        let snap = self.snapshots.get_mut(&snapshot_handle)?;
        if (snap.flags & TH32CS_SNAPPROCESS) == 0 {
            return None;
        }
        snap.cursor = 0;
        let first = snap.processes.first().cloned()?;
        snap.cursor = 1;
        Some(first)
    }

    /// KERNEL32!Process32Next.
    pub fn process32_next(&mut self, snapshot_handle: u32) -> Option<ProcessEntry32> {
        let snap = self.snapshots.get_mut(&snapshot_handle)?;
        let next = snap.processes.get(snap.cursor).cloned()?;
        snap.cursor += 1;
        Some(next)
    }

    pub fn close_snapshot(&mut self, snapshot_handle: u32) -> bool {
        self.snapshots.remove(&snapshot_handle).is_some()
    }

    pub fn process_count(&self) -> usize {
        self.processes.len()
    }
}

/// Win9x Registry Hive file backing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum RegistryHive {
    /// Stored in C:\WINDOWS\SYSTEM.DAT (HKLM, HKCC, HKDD).
    SystemDat,
    /// Stored in C:\WINDOWS\USER.DAT (HKCU, HKU).
    UserDat,
}

/// Registry value variants supported by Win9x SYSTEM.DAT / USER.DAT.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RegValue {
    Sz(String),
    Dword(u32),
    Binary(Vec<u8>),
}

/// Pure Rust Win9x Registry backed by SYSTEM.DAT and USER.DAT.
#[derive(Debug, Clone)]
pub struct Win9xRegistry {
    /// Map of (hive, uppercase key path) -> (value name -> RegValue).
    keys: BTreeMap<(RegistryHive, String), BTreeMap<String, RegValue>>,
}

impl Win9xRegistry {
    pub fn new_default(edition: Win9xEdition) -> Self {
        let mut reg = Self {
            keys: BTreeMap::new(),
        };
        let (maj, min, build) = edition.version_tuple();
        let ver_num = format!("{}.{}.{}", maj, min, build);

        reg.set(
            RegistryHive::SystemDat,
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
            "ProductName",
            RegValue::Sz(edition.display_name().to_string()),
        );
        reg.set(
            RegistryHive::SystemDat,
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
            "VersionNumber",
            RegValue::Sz(ver_num),
        );
        reg.set(
            RegistryHive::SystemDat,
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
            "SystemRoot",
            RegValue::Sz("C:\\WINDOWS".to_string()),
        );
        reg.set(
            RegistryHive::SystemDat,
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
            "ProgramFilesDir",
            RegValue::Sz("C:\\Program Files".to_string()),
        );
        reg.set(
            RegistryHive::SystemDat,
            "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
            "SubVersionNumber",
            RegValue::Sz(edition.csd_version().to_string()),
        );
        reg.set(
            RegistryHive::SystemDat,
            "HKLM\\System\\CurrentControlSet\\Services\\VxD\\VFAT",
            "StaticVxD",
            RegValue::Sz("vfat.vxd (rust-native)".to_string()),
        );
        reg.set(
            RegistryHive::UserDat,
            "HKCU\\Control Panel\\Desktop",
            "Wallpaper",
            RegValue::Sz(String::new()),
        );
        reg.set(
            RegistryHive::UserDat,
            "HKCU\\Control Panel\\Desktop",
            "TileWallpaper",
            RegValue::Sz("0".to_string()),
        );
        reg.set(
            RegistryHive::UserDat,
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer",
            "ShellState",
            RegValue::Binary(vec![0x1C, 0x00, 0x00, 0x00, 0x20, 0x08, 0x00, 0x00]),
        );
        reg.set(
            RegistryHive::UserDat,
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced",
            "WebView",
            RegValue::Dword(if edition.supports_active_desktop() { 1 } else { 0 }),
        );
        reg
    }

    pub fn set(&mut self, hive: RegistryHive, key_path: &str, value_name: &str, value: RegValue) {
        let entry = self
            .keys
            .entry((hive, key_path.to_ascii_uppercase()))
            .or_default();
        entry.insert(value_name.to_string(), value);
    }

    pub fn get(&self, hive: RegistryHive, key_path: &str, value_name: &str) -> Option<&RegValue> {
        let values = self.keys.get(&(hive, key_path.to_ascii_uppercase()))?;
        values.get(value_name).or_else(|| {
            values
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(value_name))
                .map(|(_, v)| v)
        })
    }

    pub fn delete_value(&mut self, hive: RegistryHive, key_path: &str, value_name: &str) -> bool {
        if let Some(values) = self.keys.get_mut(&(hive, key_path.to_ascii_uppercase())) {
            return values.remove(value_name).is_some();
        }
        false
    }

    pub fn key_count(&self, hive: RegistryHive) -> usize {
        self.keys.keys().filter(|(h, _)| *h == hive).count()
    }
}

/// Parsed INI document (WIN.INI / SYSTEM.INI).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IniDocument {
    /// Section name (preserved case via key lookup) -> (key -> value).
    sections: BTreeMap<String, BTreeMap<String, String>>,
}

impl IniDocument {
    pub fn parse(text: &str) -> Self {
        let mut doc = Self::default();
        let mut current_section = String::from("DEFAULT");
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                current_section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                doc.sections.entry(current_section.clone()).or_default();
                continue;
            }
            if let Some(eq) = line.find('=') {
                let key = line[..eq].trim().to_ascii_lowercase();
                let val = line[eq + 1..].trim().to_string();
                doc.sections
                    .entry(current_section.clone())
                    .or_default()
                    .insert(key, val);
            }
        }
        doc
    }

    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        self.sections
            .get(&section.to_ascii_lowercase())?
            .get(&key.to_ascii_lowercase())
            .map(String::as_str)
    }

    pub fn set(&mut self, section: &str, key: &str, value: &str) {
        self.sections
            .entry(section.to_ascii_lowercase())
            .or_default()
            .insert(key.to_ascii_lowercase(), value.to_string());
    }

    pub fn serialize(&self) -> String {
        let mut out = String::new();
        for (sec, kv) in &self.sections {
            out.push('[');
            out.push_str(sec);
            out.push_str("]\r\n");
            for (k, v) in kv {
                out.push_str(k);
                out.push('=');
                out.push_str(v);
                out.push_str("\r\n");
            }
            out.push_str("\r\n");
        }
        out
    }
}

/// Parsed AUTOEXEC.BAT startup script.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AutoexecBat {
    pub env_vars: BTreeMap<String, String>,
    pub path_entries: Vec<String>,
    pub commands: Vec<String>,
}

impl AutoexecBat {
    pub fn parse(text: &str) -> Self {
        let mut bat = Self::default();
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() {
                continue;
            }
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("REM ") || upper == "REM" || upper.starts_with("@ECHO") {
                continue;
            }
            if let Some(rest) = strip_prefix_ci(line, "SET ") {
                if let Some(eq) = rest.find('=') {
                    let k = rest[..eq].trim().to_ascii_uppercase();
                    let v = rest[eq + 1..].trim().to_string();
                    if k == "PATH" {
                        bat.path_entries = v
                            .split(';')
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                            .collect();
                    }
                    bat.env_vars.insert(k, v);
                }
            } else if let Some(rest) = strip_prefix_ci(line, "PATH") {
                let cleaned = rest.trim().trim_start_matches('=').trim();
                bat.path_entries = cleaned
                    .split(';')
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect();
                bat.env_vars.insert("PATH".to_string(), cleaned.to_string());
            } else {
                bat.commands.push(line.to_string());
            }
        }
        bat
    }
}

/// Parsed CONFIG.SYS DOS real-mode driver configuration.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ConfigSys {
    pub devices: Vec<String>,
    pub dos_mode: Option<String>,
    pub files: u32,
    pub buffers: u32,
    pub lastdrive: char,
    pub real_mode_suppressed: bool,
}

impl ConfigSys {
    pub fn parse(text: &str, edition: Win9xEdition) -> Self {
        let mut cfg = Self {
            devices: Vec::new(),
            dos_mode: None,
            files: 30,
            buffers: 20,
            lastdrive: 'Z',
            real_mode_suppressed: matches!(edition, Win9xEdition::WindowsMe),
        };
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') {
                continue;
            }
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("REM ") {
                continue;
            }
            if let Some(eq) = line.find('=') {
                let key = line[..eq].trim().to_ascii_uppercase();
                let val = line[eq + 1..].trim();
                match key.as_str() {
                    "DEVICE" | "DEVICEHIGH" => cfg.devices.push(val.to_string()),
                    "DOS" => cfg.dos_mode = Some(val.to_string()),
                    "FILES" => {
                        if let Ok(n) = val.parse::<u32>() {
                            cfg.files = n;
                        }
                    }
                    "BUFFERS" => {
                        if let Ok(n) = val.parse::<u32>() {
                            cfg.buffers = n;
                        }
                    }
                    "LASTDRIVE" => {
                        if let Some(ch) = val.chars().next() {
                            cfg.lastdrive = ch.to_ascii_uppercase();
                        }
                    }
                    _ => {}
                }
            }
        }
        cfg
    }
}

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

/// Complete Win9x text boot configuration store (WIN.INI, SYSTEM.INI, AUTOEXEC.BAT, CONFIG.SYS).
#[derive(Debug, Clone)]
pub struct BootConfigStore {
    pub win_ini: IniDocument,
    pub system_ini: IniDocument,
    pub autoexec_bat: AutoexecBat,
    pub config_sys: ConfigSys,
}

impl BootConfigStore {
    pub fn new_default(edition: Win9xEdition) -> Self {
        let win_ini_src = "\
[windows]\r\n\
load=\r\n\
run=\r\n\
NullPort=None\r\n\
\r\n\
[Desktop]\r\n\
Wallpaper=(None)\r\n\
TileWallpaper=0\r\n\
\r\n\
[intl]\r\n\
sLanguage=enu\r\n\
sCountry=United States\r\n";

        let system_ini_src = "\
[boot]\r\n\
shell=Explorer.exe\r\n\
system.drv=system.drv\r\n\
drivers=mmsystem.dll\r\n\
user.exe=user.exe\r\n\
gdi.exe=gdi.exe\r\n\
\r\n\
[386Enh]\r\n\
ebios=*ebios\r\n\
mouse=*vmouse\r\n\
device=*vpd\r\n\
32BitDiskAccess=on\r\n\
\r\n\
[vcache]\r\n\
MinFileCache=2048\r\n\
MaxFileCache=16384\r\n";

        let autoexec_src = "\
@ECHO OFF\r\n\
SET PROMPT=$P$G\r\n\
SET TEMP=C:\\WINDOWS\\TEMP\r\n\
SET TMP=C:\\WINDOWS\\TEMP\r\n\
PATH=C:\\WINDOWS;C:\\WINDOWS\\COMMAND\r\n";

        let config_src = "\
DEVICE=C:\\WINDOWS\\HIMEM.SYS\r\n\
DEVICE=C:\\WINDOWS\\EMM386.EXE NOEMS\r\n\
DOS=HIGH,UMB\r\n\
FILES=60\r\n\
BUFFERS=30\r\n\
LASTDRIVE=Z\r\n";

        Self {
            win_ini: IniDocument::parse(win_ini_src),
            system_ini: IniDocument::parse(system_ini_src),
            autoexec_bat: AutoexecBat::parse(autoexec_src),
            config_sys: ConfigSys::parse(config_src, edition),
        }
    }
}
