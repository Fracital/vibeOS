//! Virtual Machine Manager (VMM32.VXD), Ring-0 VxD service table,
//! VFAT/IFSMGR virtual filesystem with 8.3 <-> LFN mapping, and CONFIGMG PnP tree.

use std::collections::{BTreeMap, VecDeque};

/// Supported Windows 9x editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Win9xEdition {
    /// Windows 95 Retail (4.00.950)
    Windows95,
    /// Windows 98 Second Edition (4.10.2222 A)
    Windows98Se,
    /// Windows Millennium Edition (4.90.3000)
    WindowsMe,
}

impl Win9xEdition {
    pub fn version_tuple(self) -> (u32, u32, u32) {
        match self {
            Self::Windows95 => (4, 0, 950),
            Self::Windows98Se => (4, 10, 2222),
            Self::WindowsMe => (4, 90, 3000),
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Windows95 => "Microsoft Windows 95",
            Self::Windows98Se => "Microsoft Windows 98 Second Edition",
            Self::WindowsMe => "Microsoft Windows Millennium Edition",
        }
    }

    pub fn csd_version(self) -> &'static str {
        match self {
            Self::Windows95 => "",
            Self::Windows98Se => " A ",
            Self::WindowsMe => "",
        }
    }

    pub fn default_fat_type(self) -> FatType {
        match self {
            Self::Windows95 => FatType::Fat16,
            Self::Windows98Se | Self::WindowsMe => FatType::Fat32,
        }
    }

    pub fn supports_wdm_ntkern(self) -> bool {
        matches!(self, Self::Windows98Se | Self::WindowsMe)
    }

    pub fn supports_active_desktop(self) -> bool {
        matches!(self, Self::Windows98Se | Self::WindowsMe)
    }
}

/// Kind of Virtual Machine managed by VMM32.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VmKind {
    /// VM 1: hosts all Win32 processes and shared Win16 tasks.
    SystemVm,
    /// VM 2..N: isolated V86-mode MS-DOS virtual machines.
    DosVm,
}

/// Scheduling discipline for a thread or task inside VMM32.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchedulingMode {
    /// Preemptive ring-3 Win32 thread scheduled by time slice.
    PreemptiveWin32,
    /// Cooperative Win16 task serialized by the Win16Mutex.
    CooperativeWin16,
    /// V86 DOS virtual machine scheduled preemptively by VMM.
    Virtual8086Dos,
}

/// Lifecycle state of a VM or thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VmState {
    Created,
    Ready,
    Running,
    Blocked,
    Suspended,
    Terminated,
}

/// Thread Control Block managed by VMM32.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadControlBlock {
    pub tid: u32,
    pub vm_id: u32,
    pub pid: u32,
    pub name: String,
    pub mode: SchedulingMode,
    pub state: VmState,
    pub priority: u8,
    pub ticks_executed: u64,
    pub yields: u64,
}

/// Virtual Machine Control Block (VMCB).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VmControlBlock {
    pub vm_id: u32,
    pub kind: VmKind,
    pub title: String,
    pub state: VmState,
    pub priority_boost: i8,
    pub time_slice_ms: u32,
    pub conventional_kb: u32,
    pub xms_kb: u32,
    pub ticks_executed: u64,
}

/// Ring-0 Virtual Device Driver (VxD) identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum VxdId {
    Vmm,
    Vwin32,
    Ifsmgr,
    Ios,
    Configmg,
    Vpicd,
    Vtd,
    Vkd,
    Vmouse,
    Vdd,
    Vfat,
    Vcache,
    Ntkern,
}

impl VxdId {
    /// Authentic Win9x 16-bit VxD device IDs.
    pub fn device_number(self) -> u16 {
        match self {
            Self::Vmm => 0x0001,
            Self::Vpicd => 0x0003,
            Self::Vtd => 0x0005,
            Self::Vdd => 0x000A,
            Self::Vmouse => 0x000C,
            Self::Vkd => 0x000D,
            Self::Ios => 0x0010,
            Self::Vwin32 => 0x002A,
            Self::Configmg => 0x0033,
            Self::Ntkern => 0x003B,
            Self::Ifsmgr => 0x0040,
            Self::Vfat => 0x0486,
            Self::Vcache => 0x048B,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Vmm => "VMM",
            Self::Vwin32 => "VWIN32",
            Self::Ifsmgr => "IFSMGR",
            Self::Ios => "IOS",
            Self::Configmg => "CONFIGMG",
            Self::Vpicd => "VPICD",
            Self::Vtd => "VTD",
            Self::Vkd => "VKD",
            Self::Vmouse => "VMOUSE",
            Self::Vdd => "VDD",
            Self::Vfat => "VFAT",
            Self::Vcache => "VCACHE",
            Self::Ntkern => "NTKERN",
        }
    }

    pub fn all() -> [VxdId; 13] {
        [
            Self::Vmm,
            Self::Vwin32,
            Self::Ifsmgr,
            Self::Ios,
            Self::Configmg,
            Self::Vpicd,
            Self::Vtd,
            Self::Vkd,
            Self::Vmouse,
            Self::Vdd,
            Self::Vfat,
            Self::Vcache,
            Self::Ntkern,
        ]
    }
}

/// Metadata for a registered built-in Rust VxD.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdDescriptor {
    pub id: VxdId,
    pub device_number: u16,
    pub name: String,
    pub version_major: u8,
    pub version_minor: u8,
    pub service_count: u16,
    pub dispatch_count: u64,
    pub loaded: bool,
    /// Always true: implemented directly in Rust with zero external .vxd files.
    pub rust_native: bool,
}

/// Ring-0 VxD service request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdServiceCall {
    pub vxd: VxdId,
    pub service_ordinal: u16,
    pub arg0: u32,
    pub arg1: u32,
}

/// Ring-0 VxD service response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VxdCallResult {
    pub vxd: VxdId,
    pub service_ordinal: u16,
    pub status: u32,
    pub value: u32,
    pub detail: String,
}

/// FAT filesystem format supported by VFAT/IFSMGR.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FatType {
    Fat16,
    Fat32,
}

/// DOS/VFAT file attribute flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VfatAttributes {
    pub read_only: bool,
    pub hidden: bool,
    pub system: bool,
    pub archive: bool,
}

/// Single file or directory entry stored in the VFAT virtual volume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VfatEntry {
    pub full_path_lfn: String,
    pub full_path_short: String,
    pub file_name_lfn: String,
    pub short_name_83: String,
    pub is_dir: bool,
    pub attributes: VfatAttributes,
    pub data: Vec<u8>,
    pub start_cluster: u32,
    pub cluster_chain: Vec<u32>,
}

/// VFAT / IFSMGR virtual volume with FAT16/FAT32 metadata and 8.3 <-> LFN translation.
#[derive(Debug, Clone)]
pub struct VfatVolume {
    pub drive_letter: char,
    pub label: String,
    pub fat_type: FatType,
    pub bytes_per_sector: u32,
    pub sectors_per_cluster: u32,
    pub total_clusters: u32,
    next_cluster: u32,
    /// Map of uppercase LFN path -> entry.
    entries: BTreeMap<String, VfatEntry>,
    /// Map of uppercase 8.3 path -> uppercase LFN path.
    short_to_lfn: BTreeMap<String, String>,
}

impl VfatVolume {
    pub fn new(drive_letter: char, label: &str, fat_type: FatType) -> Self {
        let drive = drive_letter.to_ascii_uppercase();
        let (sectors_per_cluster, total_clusters) = match fat_type {
            FatType::Fat16 => (16, 32_768),
            FatType::Fat32 => (8, 262_144),
        };
        let mut vol = Self {
            drive_letter: drive,
            label: label.to_string(),
            fat_type,
            bytes_per_sector: 512,
            sectors_per_cluster,
            total_clusters,
            next_cluster: 2,
            entries: BTreeMap::new(),
            short_to_lfn: BTreeMap::new(),
        };
        let root_path = format!("{}:\\", drive);
        let root_entry = VfatEntry {
            full_path_lfn: root_path.clone(),
            full_path_short: root_path.clone(),
            file_name_lfn: String::new(),
            short_name_83: String::new(),
            is_dir: true,
            attributes: VfatAttributes::default(),
            data: Vec::new(),
            start_cluster: 2,
            cluster_chain: vec![2],
        };
        vol.next_cluster = 3;
        vol.entries.insert(root_path.clone(), root_entry);
        vol.short_to_lfn.insert(root_path.clone(), root_path);
        vol
    }

    pub fn cluster_size_bytes(&self) -> u32 {
        self.bytes_per_sector * self.sectors_per_cluster
    }

    pub fn normalize_path(&self, raw: &str) -> String {
        let mut s = raw.trim().replace('/', "\\");
        if s.is_empty() {
            return format!("{}:\\", self.drive_letter);
        }
        if !s.contains(':') {
            if s.starts_with('\\') {
                s = format!("{}:{}", self.drive_letter, s);
            } else {
                s = format!("{}:\\{}", self.drive_letter, s);
            }
        }
        while s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        s
    }

    /// Resolve a path that may contain either LFN or 8.3 components into the canonical uppercase LFN key.
    pub fn resolve_key(&self, raw: &str) -> Option<String> {
        let norm = self.normalize_path(raw);
        let upper = norm.to_ascii_uppercase();
        if self.entries.contains_key(&upper) {
            return Some(upper);
        }
        if let Some(lfn_key) = self.short_to_lfn.get(&upper) {
            return Some(lfn_key.clone());
        }
        // Component-by-component resolution for mixed LFN and 8.3 paths.
        if upper.len() <= 3 {
            return None;
        }
        let mut current = format!("{}:\\", self.drive_letter);
        for part in norm[3..].split('\\').filter(|p| !p.is_empty()) {
            let part_upper = part.to_ascii_uppercase();
            let candidate_lfn = join_win_path(&current, part).to_ascii_uppercase();
            if self.entries.contains_key(&candidate_lfn) {
                current = self.entries[&candidate_lfn].full_path_lfn.clone();
                continue;
            }
            let matched = self.entries.values().find(|entry| {
                parent_path(&entry.full_path_lfn).eq_ignore_ascii_case(&current)
                    && (entry.file_name_lfn.eq_ignore_ascii_case(&part_upper)
                        || entry.short_name_83.eq_ignore_ascii_case(&part_upper))
            });
            match matched {
                Some(entry) => current = entry.full_path_lfn.clone(),
                None => return None,
            }
        }
        Some(current.to_ascii_uppercase())
    }

    pub fn mkdir(&mut self, path: &str) -> Result<VfatEntry, String> {
        let norm = self.normalize_path(path);
        if norm.len() <= 3 {
            return self
                .entries
                .get(&norm.to_ascii_uppercase())
                .cloned()
                .ok_or_else(|| "Root directory missing".to_string());
        }
        if let Some(existing_key) = self.resolve_key(&norm) {
            let entry = &self.entries[&existing_key];
            if entry.is_dir {
                return Ok(entry.clone());
            }
            return Err(format!("File exists at path {}", norm));
        }
        let parent = parent_path(&norm);
        if self.resolve_key(&parent).is_none() {
            self.mkdir(&parent)?;
        }
        let parent_key = self
            .resolve_key(&parent)
            .ok_or_else(|| format!("Parent directory missing: {}", parent))?;
        let parent_entry = self.entries[&parent_key].clone();
        let leaf = leaf_name(&norm).to_string();
        let short_name = self.generate_unique_short_name(&parent_entry.full_path_lfn, &leaf);
        let full_lfn = join_win_path(&parent_entry.full_path_lfn, &leaf);
        let full_short = join_win_path(&parent_entry.full_path_short, &short_name);
        let cluster = self.alloc_clusters(1);
        let entry = VfatEntry {
            full_path_lfn: full_lfn.clone(),
            full_path_short: full_short.clone(),
            file_name_lfn: leaf,
            short_name_83: short_name,
            is_dir: true,
            attributes: VfatAttributes::default(),
            data: Vec::new(),
            start_cluster: cluster[0],
            cluster_chain: cluster,
        };
        let lfn_key = full_lfn.to_ascii_uppercase();
        let short_key = full_short.to_ascii_uppercase();
        self.entries.insert(lfn_key.clone(), entry.clone());
        self.short_to_lfn.insert(short_key, lfn_key);
        Ok(entry)
    }

    pub fn write_file(&mut self, path: &str, data: &[u8]) -> Result<VfatEntry, String> {
        let norm = self.normalize_path(path);
        let parent = parent_path(&norm);
        if self.resolve_key(&parent).is_none() {
            self.mkdir(&parent)?;
        }
        if let Some(existing_key) = self.resolve_key(&norm) {
            if self.entries[&existing_key].is_dir {
                return Err(format!("Cannot overwrite directory {}", norm));
            }
            let clusters_needed = self.clusters_for_len(data.len());
            let chain = self.alloc_clusters(clusters_needed);
            if let Some(entry) = self.entries.get_mut(&existing_key) {
                entry.data = data.to_vec();
                entry.start_cluster = chain[0];
                entry.cluster_chain = chain;
                return Ok(entry.clone());
            }
        }
        let parent_key = self
            .resolve_key(&parent)
            .ok_or_else(|| format!("Parent directory missing: {}", parent))?;
        let parent_entry = self.entries[&parent_key].clone();
        let leaf = leaf_name(&norm).to_string();
        let short_name = self.generate_unique_short_name(&parent_entry.full_path_lfn, &leaf);
        let full_lfn = join_win_path(&parent_entry.full_path_lfn, &leaf);
        let full_short = join_win_path(&parent_entry.full_path_short, &short_name);
        let clusters_needed = self.clusters_for_len(data.len());
        let chain = self.alloc_clusters(clusters_needed);
        let entry = VfatEntry {
            full_path_lfn: full_lfn.clone(),
            full_path_short: full_short.clone(),
            file_name_lfn: leaf,
            short_name_83: short_name,
            is_dir: false,
            attributes: VfatAttributes {
                archive: true,
                ..VfatAttributes::default()
            },
            data: data.to_vec(),
            start_cluster: chain[0],
            cluster_chain: chain,
        };
        let lfn_key = full_lfn.to_ascii_uppercase();
        let short_key = full_short.to_ascii_uppercase();
        self.entries.insert(lfn_key.clone(), entry.clone());
        self.short_to_lfn.insert(short_key, lfn_key);
        Ok(entry)
    }

    pub fn read_file(&self, path: &str) -> Result<&[u8], String> {
        let key = self
            .resolve_key(path)
            .ok_or_else(|| format!("File not found: {}", path))?;
        let entry = &self.entries[&key];
        if entry.is_dir {
            return Err(format!("Path is a directory: {}", path));
        }
        Ok(&entry.data)
    }

    pub fn get_entry(&self, path: &str) -> Option<&VfatEntry> {
        let key = self.resolve_key(path)?;
        self.entries.get(&key)
    }

    pub fn delete_file(&mut self, path: &str) -> Result<(), String> {
        let key = self
            .resolve_key(path)
            .ok_or_else(|| format!("File not found: {}", path))?;
        if self.entries[&key].is_dir {
            return Err(format!("Cannot delete directory with delete_file: {}", path));
        }
        let removed = self
            .entries
            .remove(&key)
            .ok_or_else(|| "Entry missing".to_string())?;
        self.short_to_lfn
            .remove(&removed.full_path_short.to_ascii_uppercase());
        Ok(())
    }

    pub fn list_dir(&self, dir_path: &str) -> Result<Vec<VfatEntry>, String> {
        let key = self
            .resolve_key(dir_path)
            .ok_or_else(|| format!("Directory not found: {}", dir_path))?;
        let dir_entry = &self.entries[&key];
        if !dir_entry.is_dir {
            return Err(format!("Not a directory: {}", dir_path));
        }
        let target_parent = dir_entry.full_path_lfn.to_ascii_uppercase();
        let mut results: Vec<VfatEntry> = self
            .entries
            .values()
            .filter(|e| {
                e.full_path_lfn.len() > 3
                    && parent_path(&e.full_path_lfn).eq_ignore_ascii_case(&target_parent)
            })
            .cloned()
            .collect();
        results.sort_by(|a, b| a.file_name_lfn.cmp(&b.file_name_lfn));
        Ok(results)
    }

    pub fn all_entries(&self) -> Vec<&VfatEntry> {
        self.entries.values().collect()
    }

    pub fn all_entries_mut(&mut self) -> Vec<&mut VfatEntry> {
        self.entries.values_mut().collect()
    }

    pub fn used_clusters(&self) -> u32 {
        self.entries
            .values()
            .map(|e| e.cluster_chain.len() as u32)
            .sum()
    }

    pub fn free_bytes(&self) -> u64 {
        let used = self.used_clusters();
        let free = self.total_clusters.saturating_sub(used);
        u64::from(free) * u64::from(self.cluster_size_bytes())
    }

    /// Reassigns contiguous cluster chains across all entries (used by Disk Defragmenter).
    pub fn compact_clusters(&mut self) -> u32 {
        let mut cursor = 2u32;
        let mut moved = 0u32;
        for entry in self.entries.values_mut() {
            let count = entry.cluster_chain.len().max(1) as u32;
            let expected: Vec<u32> = (cursor..cursor + count).collect();
            if entry.cluster_chain != expected {
                moved += count;
                entry.start_cluster = expected[0];
                entry.cluster_chain = expected;
            }
            cursor += count;
        }
        self.next_cluster = cursor;
        moved
    }

    /// Deliberately inserts a non-contiguous cluster gap for a file (useful for defrag tests).
    pub fn set_entry_clusters(&mut self, path: &str, clusters: Vec<u32>) -> Result<(), String> {
        let key = self
            .resolve_key(path)
            .ok_or_else(|| format!("Entry not found: {}", path))?;
        if clusters.is_empty() {
            return Err("Cluster chain cannot be empty".to_string());
        }
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.start_cluster = clusters[0];
            entry.cluster_chain = clusters;
        }
        Ok(())
    }

    fn clusters_for_len(&self, byte_len: usize) -> u32 {
        let cs = self.cluster_size_bytes() as usize;
        if byte_len == 0 {
            1
        } else {
            byte_len.div_ceil(cs) as u32
        }
    }

    fn alloc_clusters(&mut self, count: u32) -> Vec<u32> {
        let mut out = Vec::with_capacity(count as usize);
        for _ in 0..count {
            out.push(self.next_cluster);
            self.next_cluster += 1;
        }
        out
    }

    fn generate_unique_short_name(&self, parent_lfn: &str, lfn: &str) -> String {
        let existing_in_dir: Vec<String> = self
            .entries
            .values()
            .filter(|e| {
                e.full_path_lfn.len() > 3
                    && parent_path(&e.full_path_lfn).eq_ignore_ascii_case(parent_lfn)
            })
            .map(|e| e.short_name_83.to_ascii_uppercase())
            .collect();
        generate_vfat_83_name(lfn, &existing_in_dir)
    }
}

/// Generates a Windows 9x VFAT 8.3 short filename from a Long Filename (LFN),
/// avoiding collisions against `existing_short_names` in the same directory.
pub fn generate_vfat_83_name(lfn: &str, existing_short_names: &[String]) -> String {
    let trimmed = lfn.trim().trim_start_matches('.');
    let (raw_base, raw_ext) = match trimmed.rfind('.') {
        Some(idx) if idx > 0 => (&trimmed[..idx], &trimmed[idx + 1..]),
        _ => (trimmed, ""),
    };

    let clean_base: String = raw_base
        .chars()
        .filter(|c| is_valid_fat_char(*c))
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let clean_ext: String = raw_ext
        .chars()
        .filter(|c| is_valid_fat_char(*c))
        .take(3)
        .map(|c| c.to_ascii_uppercase())
        .collect();

    let needs_tilde = raw_base.len() > 8
        || raw_ext.len() > 3
        || raw_base.contains(' ')
        || raw_base.contains('.')
        || clean_base != raw_base.to_ascii_uppercase()
        || clean_ext != raw_ext.to_ascii_uppercase();

    let base_non_empty = if clean_base.is_empty() {
        "FILE".to_string()
    } else {
        clean_base
    };

    if !needs_tilde {
        let candidate = if clean_ext.is_empty() {
            base_non_empty.clone()
        } else {
            format!("{}.{}", base_non_empty, clean_ext)
        };
        if !existing_short_names
            .iter()
            .any(|s| s.eq_ignore_ascii_case(&candidate))
        {
            return candidate;
        }
    }

    for n in 1..=9999u32 {
        let suffix = format!("~{}", n);
        let max_prefix = 8usize.saturating_sub(suffix.len());
        let prefix: String = base_non_empty.chars().take(max_prefix).collect();
        let candidate = if clean_ext.is_empty() {
            format!("{}{}", prefix, suffix)
        } else {
            format!("{}{}.{}", prefix, suffix, clean_ext)
        };
        if !existing_short_names
            .iter()
            .any(|s| s.eq_ignore_ascii_case(&candidate))
        {
            return candidate;
        }
    }

    format!("FILE~999.DAT")
}

fn is_valid_fat_char(c: char) -> bool {
    c.is_ascii_alphanumeric()
        || matches!(
            c,
            '_' | '-' | '$' | '!' | '#' | '%' | '&' | '(' | ')' | '@' | '^' | '{' | '}'
        )
}

fn parent_path(path: &str) -> String {
    if path.len() <= 3 {
        return path.to_string();
    }
    match path.rfind('\\') {
        Some(idx) if idx <= 2 => format!("{}\\", &path[..2]),
        Some(idx) => path[..idx].to_string(),
        None => path.to_string(),
    }
}

fn leaf_name(path: &str) -> &str {
    match path.rfind('\\') {
        Some(idx) => &path[idx + 1..],
        None => path,
    }
}

fn join_win_path(parent: &str, child: &str) -> String {
    if parent.ends_with('\\') {
        format!("{}{}", parent, child)
    } else {
        format!("{}\\{}", parent, child)
    }
}

/// Bus enumerator categories in Windows 9x CONFIGMG.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BusEnumerator {
    Root,
    Pci,
    Isa,
    Display,
    Monitor,
    Mouse,
    Keyboard,
}

impl BusEnumerator {
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Root => "ROOT",
            Self::Pci => "PCI",
            Self::Isa => "ISA",
            Self::Display => "DISPLAY",
            Self::Monitor => "MONITOR",
            Self::Mouse => "MOUSE",
            Self::Keyboard => "KEYBOARD",
        }
    }

    pub fn all() -> [BusEnumerator; 7] {
        [
            Self::Root,
            Self::Pci,
            Self::Isa,
            Self::Display,
            Self::Monitor,
            Self::Mouse,
            Self::Keyboard,
        ]
    }
}

/// Status of a Plug-and-Play DevNode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DevNodeStatus {
    Started,
    Stopped,
    Disabled,
    Problem(u32),
}

/// Plug-and-Play Device Node managed by CONFIGMG.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevNode {
    pub devnode_id: u32,
    pub parent_id: Option<u32>,
    pub bus: BusEnumerator,
    pub hardware_id: String,
    pub description: String,
    pub driver_vxd: VxdId,
    pub irq: Option<u8>,
    pub io_range: Option<(u16, u16)>,
    pub dma: Option<u8>,
    pub status: DevNodeStatus,
}

/// CONFIGMG Plug-and-Play device tree manager.
#[derive(Debug, Clone)]
pub struct ConfigManager {
    next_id: u32,
    nodes: BTreeMap<u32, DevNode>,
}

impl ConfigManager {
    pub fn new_default_win9x(edition: Win9xEdition) -> Self {
        let mut cm = Self {
            next_id: 1,
            nodes: BTreeMap::new(),
        };
        let root_id = cm.add_devnode(
            None,
            BusEnumerator::Root,
            "ROOT\\*PNP0C00\\0000",
            "Plug and Play BIOS",
            VxdId::Configmg,
            None,
            None,
            None,
        );
        let pci_id = cm.add_devnode(
            Some(root_id),
            BusEnumerator::Pci,
            "PCI\\VEN_8086&DEV_7190&SUBSYS_00000000",
            "Intel 82443BX PCI Host Bridge",
            if edition.supports_wdm_ntkern() {
                VxdId::Ntkern
            } else {
                VxdId::Ios
            },
            Some(9),
            Some((0x0CF8, 0x0CFF)),
            None,
        );
        cm.add_devnode(
            Some(root_id),
            BusEnumerator::Isa,
            "ISA\\*PNP0501\\0000",
            "Standard ISA Communications Port (COM1)",
            VxdId::Vpicd,
            Some(4),
            Some((0x03F8, 0x03FF)),
            None,
        );
        let disp_id = cm.add_devnode(
            Some(pci_id),
            BusEnumerator::Display,
            "DISPLAY\\VIBE_SVGA_9X\\0000",
            "vibeOS Super VGA PCI Adapter (Rust VDD)",
            VxdId::Vdd,
            Some(11),
            Some((0x03C0, 0x03DF)),
            None,
        );
        cm.add_devnode(
            Some(disp_id),
            BusEnumerator::Monitor,
            "MONITOR\\DEFAULT_MONITOR\\0000",
            "Plug and Play Monitor",
            VxdId::Vdd,
            None,
            None,
            None,
        );
        cm.add_devnode(
            Some(root_id),
            BusEnumerator::Mouse,
            "MOUSE\\*PNP0F03\\0000",
            "PS/2 Compatible Mouse Port",
            VxdId::Vmouse,
            Some(12),
            Some((0x0060, 0x0064)),
            None,
        );
        cm.add_devnode(
            Some(root_id),
            BusEnumerator::Keyboard,
            "KEYBOARD\\*PNP0303\\0000",
            "Standard 101/102-Key or Microsoft Natural Keyboard",
            VxdId::Vkd,
            Some(1),
            Some((0x0060, 0x0064)),
            None,
        );
        cm
    }

    #[allow(clippy::too_many_arguments)]
    pub fn add_devnode(
        &mut self,
        parent_id: Option<u32>,
        bus: BusEnumerator,
        hardware_id: &str,
        description: &str,
        driver_vxd: VxdId,
        irq: Option<u8>,
        io_range: Option<(u16, u16)>,
        dma: Option<u8>,
    ) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        let node = DevNode {
            devnode_id: id,
            parent_id,
            bus,
            hardware_id: hardware_id.to_string(),
            description: description.to_string(),
            driver_vxd,
            irq,
            io_range,
            dma,
            status: DevNodeStatus::Started,
        };
        self.nodes.insert(id, node);
        id
    }

    pub fn locate_devnode(&self, hardware_id_substring: &str) -> Option<&DevNode> {
        let needle = hardware_id_substring.to_ascii_uppercase();
        self.nodes
            .values()
            .find(|n| n.hardware_id.to_ascii_uppercase().contains(&needle))
    }

    pub fn devnodes_by_bus(&self, bus: BusEnumerator) -> Vec<&DevNode> {
        self.nodes.values().filter(|n| n.bus == bus).collect()
    }

    pub fn all_devnodes(&self) -> Vec<&DevNode> {
        self.nodes.values().collect()
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }
}

/// Virtual Machine Manager (VMM32.VXD) implemented in 100% Rust.
#[derive(Debug, Clone)]
pub struct Vmm32 {
    pub edition: Win9xEdition,
    pub vms: BTreeMap<u32, VmControlBlock>,
    pub threads: BTreeMap<u32, ThreadControlBlock>,
    run_queue: VecDeque<u32>,
    pub active_vm_id: u32,
    pub active_tid: Option<u32>,
    pub win16_lock_owner_tid: Option<u32>,
    pub system_time_ms: u64,
    pub vxds: BTreeMap<VxdId, VxdDescriptor>,
    pub vfat_c: VfatVolume,
    pub configmg: ConfigManager,
    pub vcache_hits: u64,
    pub vcache_misses: u64,
    next_vm_id: u32,
    next_tid: u32,
}

impl Vmm32 {
    pub fn boot(edition: Win9xEdition) -> Self {
        let mut vms = BTreeMap::new();
        vms.insert(
            1,
            VmControlBlock {
                vm_id: 1,
                kind: VmKind::SystemVm,
                title: "System VM (Win32 / Shared Win16)".to_string(),
                state: VmState::Running,
                priority_boost: 2,
                time_slice_ms: 20,
                conventional_kb: 640,
                xms_kb: 65_536,
                ticks_executed: 0,
            },
        );

        let (maj, min, _) = edition.version_tuple();
        let mut vxds = BTreeMap::new();
        for id in VxdId::all() {
            let loaded = if id == VxdId::Ntkern {
                edition.supports_wdm_ntkern()
            } else {
                true
            };
            vxds.insert(
                id,
                VxdDescriptor {
                    id,
                    device_number: id.device_number(),
                    name: id.name().to_string(),
                    version_major: maj as u8,
                    version_minor: min as u8,
                    service_count: match id {
                        VxdId::Vmm => 312,
                        VxdId::Vwin32 => 94,
                        VxdId::Ifsmgr => 108,
                        VxdId::Configmg => 116,
                        _ => 32,
                    },
                    dispatch_count: 0,
                    loaded,
                    rust_native: true,
                },
            );
        }

        let mut vfat_c = VfatVolume::new('C', "VIBE9X", edition.default_fat_type());
        let _ = vfat_c.mkdir("C:\\WINDOWS");
        let _ = vfat_c.mkdir("C:\\WINDOWS\\SYSTEM");
        let _ = vfat_c.mkdir("C:\\WINDOWS\\SYSTEM\\VMM32");
        let _ = vfat_c.mkdir("C:\\WINDOWS\\COMMAND");
        let _ = vfat_c.mkdir("C:\\WINDOWS\\Desktop");
        let _ = vfat_c.mkdir("C:\\Program Files");
        let _ = vfat_c.mkdir("C:\\My Documents");

        let configmg = ConfigManager::new_default_win9x(edition);

        Self {
            edition,
            vms,
            threads: BTreeMap::new(),
            run_queue: VecDeque::new(),
            active_vm_id: 1,
            active_tid: None,
            win16_lock_owner_tid: None,
            system_time_ms: 0,
            vxds,
            vfat_c,
            configmg,
            vcache_hits: 0,
            vcache_misses: 0,
            next_vm_id: 2,
            next_tid: 1,
        }
    }

    /// Creates a new V86 MS-DOS Virtual Machine (VM 2..N).
    pub fn create_dos_vm(&mut self, title: &str) -> u32 {
        let vm_id = self.next_vm_id;
        self.next_vm_id += 1;
        self.vms.insert(
            vm_id,
            VmControlBlock {
                vm_id,
                kind: VmKind::DosVm,
                title: title.to_string(),
                state: VmState::Ready,
                priority_boost: 0,
                time_slice_ms: 20,
                conventional_kb: 612,
                xms_kb: 16_384,
                ticks_executed: 0,
            },
        );
        self.spawn_thread(vm_id, 0, title, SchedulingMode::Virtual8086Dos, 8);
        vm_id
    }

    pub fn terminate_vm(&mut self, vm_id: u32) -> Result<(), String> {
        if vm_id == 1 {
            return Err("Cannot terminate System VM (VM 1)".to_string());
        }
        let vm = self
            .vms
            .get_mut(&vm_id)
            .ok_or_else(|| format!("VM {} not found", vm_id))?;
        vm.state = VmState::Terminated;
        for t in self.threads.values_mut() {
            if t.vm_id == vm_id {
                t.state = VmState::Terminated;
            }
        }
        self.run_queue.retain(|tid| {
            self.threads
                .get(tid)
                .map(|t| t.vm_id != vm_id)
                .unwrap_or(false)
        });
        if self.active_vm_id == vm_id {
            self.active_vm_id = 1;
        }
        Ok(())
    }

    pub fn spawn_thread(
        &mut self,
        vm_id: u32,
        pid: u32,
        name: &str,
        mode: SchedulingMode,
        priority: u8,
    ) -> u32 {
        let tid = self.next_tid;
        self.next_tid += 1;
        let tcb = ThreadControlBlock {
            tid,
            vm_id,
            pid,
            name: name.to_string(),
            mode,
            state: VmState::Ready,
            priority,
            ticks_executed: 0,
            yields: 0,
        };
        self.threads.insert(tid, tcb);
        self.run_queue.push_back(tid);
        tid
    }

    pub fn acquire_win16_lock(&mut self, tid: u32) -> bool {
        match self.win16_lock_owner_tid {
            None => {
                self.win16_lock_owner_tid = Some(tid);
                true
            }
            Some(owner) if owner == tid => true,
            Some(_) => false,
        }
    }

    pub fn release_win16_lock(&mut self, tid: u32) -> bool {
        if self.win16_lock_owner_tid == Some(tid) {
            self.win16_lock_owner_tid = None;
            true
        } else {
            false
        }
    }

    /// Cooperative yield for Win16 tasks (releases Win16Lock and rotates queue).
    pub fn yield_cooperative(&mut self, tid: u32) {
        if self.win16_lock_owner_tid == Some(tid) {
            self.win16_lock_owner_tid = None;
        }
        if let Some(t) = self.threads.get_mut(&tid) {
            t.yields += 1;
            if t.state == VmState::Running {
                t.state = VmState::Ready;
            }
        }
    }

    /// Advances the VMM32 scheduler by one time slice (`elapsed_ms`).
    pub fn schedule_tick(&mut self, elapsed_ms: u64) -> Option<u32> {
        self.system_time_ms += elapsed_ms;
        let queue_len = self.run_queue.len();
        for _ in 0..queue_len {
            let tid = self.run_queue.pop_front()?;
            let Some(tcb) = self.threads.get(&tid) else {
                continue;
            };
            if tcb.state == VmState::Terminated || tcb.state == VmState::Suspended {
                continue;
            }
            // Cooperative Win16 tasks cannot preempt another holder of Win16Lock.
            if tcb.mode == SchedulingMode::CooperativeWin16 {
                if let Some(owner) = self.win16_lock_owner_tid {
                    if owner != tid {
                        self.run_queue.push_back(tid);
                        continue;
                    }
                }
            }
            let vm_id = tcb.vm_id;
            if let Some(prev_tid) = self.active_tid {
                if prev_tid != tid {
                    if let Some(prev) = self.threads.get_mut(&prev_tid) {
                        if prev.state == VmState::Running {
                            prev.state = VmState::Ready;
                        }
                    }
                }
            }
            if let Some(t) = self.threads.get_mut(&tid) {
                t.state = VmState::Running;
                t.ticks_executed += 1;
            }
            if let Some(vm) = self.vms.get_mut(&vm_id) {
                vm.state = VmState::Running;
                vm.ticks_executed += 1;
            }
            self.active_tid = Some(tid);
            self.active_vm_id = vm_id;
            self.run_queue.push_back(tid);
            return Some(tid);
        }
        None
    }

    /// Dispatches a ring-0 VxD service call through the built-in Rust VxD table.
    pub fn dispatch_vxd(&mut self, call: VxdServiceCall) -> Result<VxdCallResult, String> {
        let Some(desc) = self.vxds.get_mut(&call.vxd) else {
            return Err(format!("Unknown VxD {:?}", call.vxd));
        };
        if !desc.loaded {
            return Err(format!("VxD {} is not loaded on {:?}", desc.name, self.edition));
        }
        desc.dispatch_count += 1;
        let (maj, min, build) = self.edition.version_tuple();

        let (value, detail) = match call.vxd {
            VxdId::Vmm => match call.service_ordinal {
                0x0000 => (((maj << 8) | min) & 0xFFFF, "VMM_Get_VMM_Version".to_string()),
                0x0001 => (1, "VMM_Get_Sys_VM_Handle".to_string()),
                _ => (self.vms.len() as u32, format!("VMM_Service_{:#06X}", call.service_ordinal)),
            },
            VxdId::Vwin32 => (build, format!("VWIN32_Service_{:#06X}", call.service_ordinal)),
            VxdId::Ifsmgr => (
                self.vfat_c.all_entries().len() as u32,
                format!("IFSMGR_Ring0_FileIO({:#06X})", call.service_ordinal),
            ),
            VxdId::Ios => (
                self.vfat_c.total_clusters,
                format!("IOS_BlockDev_Dispatch({:#06X})", call.service_ordinal),
            ),
            VxdId::Configmg => (
                self.configmg.node_count() as u32,
                format!("CONFIGMG_PnP_Service({:#06X})", call.service_ordinal),
            ),
            VxdId::Vpicd => (16, "VPICD_Virtual_IRQ_Mask".to_string()),
            VxdId::Vtd => (
                (self.system_time_ms & 0xFFFF_FFFF) as u32,
                "VTD_Get_Real_Time".to_string(),
            ),
            VxdId::Vkd => (0x0101, "VKD_Virtual_Keyboard_Ready".to_string()),
            VxdId::Vmouse => (0x0003, "VMOUSE_PS2_Buttons".to_string()),
            VxdId::Vdd => (0x0320_0258, "VDD_SVGA_800x600".to_string()),
            VxdId::Vfat => (
                self.vfat_c.used_clusters(),
                format!("VFAT_Cluster_Count({:?})", self.vfat_c.fat_type),
            ),
            VxdId::Vcache => {
                if call.arg0 != 0 {
                    self.vcache_hits += 1;
                } else {
                    self.vcache_misses += 1;
                }
                (self.vcache_hits as u32, "VCACHE_Block_Lookup".to_string())
            }
            VxdId::Ntkern => (1, "NTKERN_WDM_Service_Ready".to_string()),
        };

        Ok(VxdCallResult {
            vxd: call.vxd,
            service_ordinal: call.service_ordinal,
            status: 0,
            value,
            detail,
        })
    }

    pub fn loaded_vxd_count(&self) -> usize {
        self.vxds.values().filter(|d| d.loaded).count()
    }
}
