//! Windows 1.x/2.x/3.x/9x `KRNL386.EXE` Win16 Kernel implementation.
//!
//! Provides:
//! - 16-bit LDT selector allocator (`AllocSelector`, `FreeSelector`,
//!   `SetSelectorBase`, `SetSelectorLimit`, `SelectorAccessRights`).
//! - Global heap (`GlobalAlloc`, `GlobalLock`, `GlobalUnlock`, `GlobalFree`,
//!   `GlobalReAlloc`, `GlobalSize`) supporting moveable and fixed allocations.
//! - Local 64 KiB DS heap (`LocalAlloc`, `LocalLock`, `LocalUnlock`,
//!   `LocalFree`, `LocalSize`).
//! - Profile INI store (`GetProfileString`, `WriteProfileString`,
//!   `GetPrivateProfileString`, `WritePrivateProfileString`) backed by
//!   `WIN.INI` and `SYSTEM.INI`.
//! - New Executable (`NE`) module loader (`LoadModule`, `GetModuleHandle`,
//!   `GetProcAddress`, `FreeModule`) with segment table allocation and
//!   ordinal/name export resolution.
//! - `WinExec` process launcher.

use std::collections::{BTreeMap, HashMap};

// GlobalAlloc flags.
pub const GMEM_FIXED: u16 = 0x0000;
pub const GMEM_MOVEABLE: u16 = 0x0002;
pub const GMEM_ZEROINIT: u16 = 0x0040;
pub const GMEM_DISCARDABLE: u16 = 0x0100;
pub const GHND: u16 = GMEM_MOVEABLE | GMEM_ZEROINIT;
pub const GPTR: u16 = GMEM_FIXED | GMEM_ZEROINIT;

// LocalAlloc flags.
pub const LMEM_FIXED: u16 = 0x0000;
pub const LMEM_MOVEABLE: u16 = 0x0002;
pub const LMEM_ZEROINIT: u16 = 0x0040;
pub const LHND: u16 = LMEM_MOVEABLE | LMEM_ZEROINIT;
pub const LPTR: u16 = LMEM_FIXED | LMEM_ZEROINIT;

// LDT selector access rights bits (x86 protected mode descriptor access + flags).
pub const LDT_ACCESS_DATA_RW: u16 = 0x00F2; // Present, DPL=3, Data, Writable
pub const LDT_ACCESS_CODE_RX: u16 = 0x00FA; // Present, DPL=3, Code, Readable

// WinExec error codes (values <= 31 indicate error per Win16 specification).
pub const WINEXEC_ERR_OOM: u16 = 0;
pub const WINEXEC_ERR_FILE_NOT_FOUND: u16 = 2;
pub const WINEXEC_ERR_PATH_NOT_FOUND: u16 = 3;
pub const WINEXEC_ERR_BAD_FORMAT: u16 = 11;

// NE segment flags.
pub const NE_SEG_DATA: u16 = 0x0001;
pub const NE_SEG_MOVEABLE: u16 = 0x0010;
pub const NE_SEG_PRELOAD: u16 = 0x0040;

/// Size of a Win16 local DS heap (64 KiB).
pub const LOCAL_HEAP_BYTES: usize = 65_536;

/// Errors returned by `KRNL386.EXE` APIs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Win16Error {
    OutOfSelectors,
    InvalidSelector(u16),
    InvalidGlobalHandle(u16),
    InvalidLocalHandle(u16),
    OutOfLocalMemory,
    BlockStillLocked(u16),
    InvalidNeHeader(&'static str),
    ModuleNotFound(String),
    ExportNotFound(String),
    OutOfBounds,
}

/// Protected-mode 16-bit LDT descriptor entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LdtDescriptor {
    pub selector: u16,
    pub base: u32,
    pub limit: u32,
    pub access_rights: u16,
    pub allocated: bool,
}

/// Global heap allocation block managed by `GlobalAlloc`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GlobalBlock {
    pub handle: u16,
    pub selector: u16,
    pub flags: u16,
    pub lock_count: u32,
    pub linear_addr: u32,
    pub data: Vec<u8>,
}

/// Allocation metadata inside the 64 KiB local DS heap.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalBlockMeta {
    pub handle: u16,
    pub offset: u16,
    pub size: u16,
    pub flags: u16,
    pub lock_count: u16,
}

/// 64 KiB DS-relative local heap (`LocalAlloc` / `LocalFree`).
#[derive(Debug, Clone)]
pub struct LocalHeap64K {
    memory: Vec<u8>,
    blocks: BTreeMap<u16, LocalBlockMeta>,
    free_ranges: Vec<(u16, u16)>,
    next_handle: u16,
}

impl Default for LocalHeap64K {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalHeap64K {
    /// Initializes a 64 KiB local heap with offset 0..16 reserved for the Win16 local heap header.
    pub fn new() -> Self {
        Self {
            memory: vec![0u8; LOCAL_HEAP_BYTES],
            blocks: BTreeMap::new(),
            free_ranges: vec![(0x0010, (LOCAL_HEAP_BYTES - 0x0010) as u16)],
            next_handle: 0x0010,
        }
    }

    /// `LocalAlloc`: allocates `size` bytes from the 64 KiB DS heap.
    pub fn local_alloc(&mut self, flags: u16, size: u16) -> Result<u16, Win16Error> {
        let alloc_size = size.max(1);
        let aligned = alloc_size.saturating_add(1) & !1;
        let idx = self
            .free_ranges
            .iter()
            .position(|&(_, len)| len >= aligned)
            .ok_or(Win16Error::OutOfLocalMemory)?;

        let (offset, len) = self.free_ranges[idx];
        if len == aligned {
            self.free_ranges.remove(idx);
        } else {
            self.free_ranges[idx] = (offset + aligned, len - aligned);
        }

        let start = offset as usize;
        let end = start + aligned as usize;
        if (flags & LMEM_ZEROINIT) != 0 {
            self.memory[start..end].fill(0);
        }

        let handle = if (flags & LMEM_MOVEABLE) == 0 {
            offset
        } else {
            let mut h = self.next_handle;
            while self.blocks.contains_key(&h) || h == 0 {
                h = h.wrapping_add(2);
                if h < 0x0010 {
                    h = 0x0010;
                }
            }
            self.next_handle = h.wrapping_add(2);
            h
        };

        self.blocks.insert(
            handle,
            LocalBlockMeta {
                handle,
                offset,
                size: aligned,
                flags,
                lock_count: 0,
            },
        );
        Ok(handle)
    }

    /// `LocalLock`: locks a local handle and returns its 16-bit DS near pointer offset.
    pub fn local_lock(&mut self, handle: u16) -> Result<u16, Win16Error> {
        let meta = self
            .blocks
            .get_mut(&handle)
            .ok_or(Win16Error::InvalidLocalHandle(handle))?;
        meta.lock_count = meta.lock_count.saturating_add(1);
        Ok(meta.offset)
    }

    /// `LocalUnlock`: decrements the lock count and returns whether the block remains locked.
    pub fn local_unlock(&mut self, handle: u16) -> Result<bool, Win16Error> {
        let meta = self
            .blocks
            .get_mut(&handle)
            .ok_or(Win16Error::InvalidLocalHandle(handle))?;
        meta.lock_count = meta.lock_count.saturating_sub(1);
        Ok(meta.lock_count > 0)
    }

    /// `LocalSize`: returns the byte size of a local heap allocation.
    pub fn local_size(&self, handle: u16) -> Result<u16, Win16Error> {
        self.blocks
            .get(&handle)
            .map(|m| m.size)
            .ok_or(Win16Error::InvalidLocalHandle(handle))
    }

    /// `LocalFree`: releases a local heap allocation and coalesces adjacent free spans.
    pub fn local_free(&mut self, handle: u16) -> Result<(), Win16Error> {
        let meta = self
            .blocks
            .remove(&handle)
            .ok_or(Win16Error::InvalidLocalHandle(handle))?;
        self.free_ranges.push((meta.offset, meta.size));
        self.free_ranges.sort_by_key(|&(off, _)| off);

        let mut merged: Vec<(u16, u16)> = Vec::with_capacity(self.free_ranges.len());
        for (off, len) in self.free_ranges.drain(..) {
            if let Some(last) = merged.last_mut()
                && last.0.saturating_add(last.1) == off
            {
                last.1 = last.1.saturating_add(len);
                continue;
            }
            merged.push((off, len));
        }
        self.free_ranges = merged;
        Ok(())
    }

    /// Writes bytes into the 64 KiB DS buffer at `ds_offset`.
    pub fn write_ds(&mut self, ds_offset: u16, bytes: &[u8]) -> Result<(), Win16Error> {
        let start = ds_offset as usize;
        let end = start + bytes.len();
        if end > self.memory.len() {
            return Err(Win16Error::OutOfBounds);
        }
        self.memory[start..end].copy_from_slice(bytes);
        Ok(())
    }

    /// Reads bytes from the 64 KiB DS buffer at `ds_offset`.
    pub fn read_ds(&self, ds_offset: u16, len: usize) -> Result<Vec<u8>, Win16Error> {
        let start = ds_offset as usize;
        let end = start + len;
        if end > self.memory.len() {
            return Err(Win16Error::OutOfBounds);
        }
        Ok(self.memory[start..end].to_vec())
    }
}

/// Parsed segment from a Win16 New Executable (`NE`) image.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeSegment {
    pub seg_index: u16,
    pub selector: u16,
    pub flags: u16,
    pub file_offset: u32,
    pub length: u32,
    pub min_alloc: u32,
    pub data: Vec<u8>,
}

/// Loaded Win16 New Executable (`NE`) module.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeModule {
    pub hmodule: u16,
    pub name: String,
    pub path: String,
    pub entry_cs: u16,
    pub entry_ip: u16,
    pub auto_ds: u16,
    pub segments: Vec<NeSegment>,
    /// Maps export ordinal -> `(segment_1based, offset)`.
    pub exports_by_ordinal: BTreeMap<u16, (u16, u16)>,
    /// Maps uppercase export name -> ordinal.
    pub exports_by_name: BTreeMap<String, u16>,
    pub ref_count: u32,
}

/// Parsed NE binary representation before LDT selectors are bound.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedNeImage {
    pub module_name: String,
    pub entry_cs: u16,
    pub entry_ip: u16,
    pub auto_ds: u16,
    pub segments: Vec<NeSegment>,
    pub exports_by_ordinal: BTreeMap<u16, (u16, u16)>,
    pub exports_by_name: BTreeMap<String, u16>,
}

/// Launched Win16 task record created by `WinExec`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Win16Task {
    pub hinstance: u16,
    pub executable: String,
    pub arguments: String,
    pub cmd_show: u16,
}

/// Case-insensitive INI file representation (`WIN.INI`, `SYSTEM.INI`, private INIs).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IniFile {
    sections: BTreeMap<String, BTreeMap<String, String>>,
}

impl IniFile {
    /// Parses INI text with `[Section]` headers and `Key=Value` entries.
    pub fn parse(text: &str) -> Self {
        let mut ini = Self::default();
        let mut cur_section = String::new();
        for raw_line in text.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                cur_section = line[1..line.len() - 1].trim().to_ascii_lowercase();
                ini.sections.entry(cur_section.clone()).or_default();
            } else if let Some(eq) = line.find('=') {
                let key = line[..eq].trim().to_ascii_lowercase();
                let val = line[eq + 1..].trim().to_string();
                if !key.is_empty() {
                    ini.sections
                        .entry(cur_section.clone())
                        .or_default()
                        .insert(key, val);
                }
            }
        }
        ini
    }

    /// Serializes the INI store back into standard Windows INI text.
    pub fn serialize(&self) -> String {
        let mut out = String::new();
        for (sec, kvs) in &self.sections {
            if !sec.is_empty() {
                out.push('[');
                out.push_str(sec);
                out.push_str("]\r\n");
            }
            for (k, v) in kvs {
                out.push_str(k);
                out.push('=');
                out.push_str(v);
                out.push_str("\r\n");
            }
        }
        out
    }

    pub fn get(&self, section: &str, key: &str) -> Option<&str> {
        let sec = section.to_ascii_lowercase();
        let k = key.to_ascii_lowercase();
        self.sections
            .get(&sec)
            .and_then(|m| m.get(&k))
            .map(String::as_str)
    }

    pub fn set(&mut self, section: &str, key: &str, value: Option<&str>) {
        let sec = section.to_ascii_lowercase();
        let k = key.to_ascii_lowercase();
        match value {
            Some(v) => {
                self.sections
                    .entry(sec)
                    .or_default()
                    .insert(k, String::from(v));
            }
            None => {
                if let Some(m) = self.sections.get_mut(&sec) {
                    m.remove(&k);
                }
            }
        }
    }
}

/// Parses a Win16 MZ+NE executable/DLL image into segments, resident name table,
/// and entry table ordinals.
pub fn parse_ne_image(bytes: &[u8]) -> Result<ParsedNeImage, Win16Error> {
    if bytes.len() < 0x40 || &bytes[0..2] != b"MZ" {
        return Err(Win16Error::InvalidNeHeader("missing MZ stub"));
    }
    let ne_off = u32::from_le_bytes([bytes[0x3C], bytes[0x3D], bytes[0x3E], bytes[0x3F]]) as usize;
    if ne_off + 0x40 > bytes.len() || &bytes[ne_off..ne_off + 2] != b"NE" {
        return Err(Win16Error::InvalidNeHeader("missing NE header"));
    }

    let read_u16 = |off: usize| -> u16 { u16::from_le_bytes([bytes[off], bytes[off + 1]]) };

    let entry_table_rel = read_u16(ne_off + 0x04) as usize;
    let entry_table_len = read_u16(ne_off + 0x06) as usize;
    let auto_ds = read_u16(ne_off + 0x0E);
    let entry_ip = read_u16(ne_off + 0x14);
    let entry_cs = read_u16(ne_off + 0x16);
    let seg_count = read_u16(ne_off + 0x1C) as usize;
    let seg_table_rel = read_u16(ne_off + 0x22) as usize;
    let res_name_rel = read_u16(ne_off + 0x26) as usize;
    let align_shift = read_u16(ne_off + 0x32);
    let sector_size = 1u32.checked_shl(u32::from(align_shift)).unwrap_or(512);

    // Parse segment table (8 bytes per entry).
    let seg_table_off = ne_off + seg_table_rel;
    if seg_table_off + seg_count * 8 > bytes.len() {
        return Err(Win16Error::InvalidNeHeader("truncated segment table"));
    }
    let mut segments = Vec::with_capacity(seg_count);
    for i in 0..seg_count {
        let off = seg_table_off + i * 8;
        let file_sector = read_u16(off) as u32;
        let raw_len = read_u16(off + 2) as u32;
        let flags = read_u16(off + 4);
        let raw_min = read_u16(off + 6) as u32;
        let file_offset = file_sector * sector_size;
        let length = if file_sector != 0 && raw_len == 0 {
            65_536
        } else {
            raw_len
        };
        let min_alloc = if raw_min == 0 { 65_536 } else { raw_min }.max(length);

        let mut data = vec![0u8; min_alloc as usize];
        if file_sector != 0 && length > 0 {
            let start = file_offset as usize;
            let copy_len = (length as usize).min(bytes.len().saturating_sub(start));
            if copy_len > 0 {
                data[..copy_len].copy_from_slice(&bytes[start..start + copy_len]);
            }
        }

        segments.push(NeSegment {
            seg_index: (i + 1) as u16,
            selector: 0,
            flags,
            file_offset,
            length,
            min_alloc,
            data,
        });
    }

    // Parse resident name table (first entry is module name with ordinal 0).
    let mut module_name = String::from("MODULE");
    let mut exports_by_name = BTreeMap::new();
    let mut pos = ne_off + res_name_rel;
    let mut first = true;
    while pos < bytes.len() {
        let name_len = bytes[pos] as usize;
        pos += 1;
        if name_len == 0 || pos + name_len + 2 > bytes.len() {
            break;
        }
        let name = String::from_utf8_lossy(&bytes[pos..pos + name_len]).into_owned();
        pos += name_len;
        let ordinal = read_u16(pos);
        pos += 2;
        if first {
            module_name = name;
            first = false;
        } else {
            exports_by_name.insert(name.to_ascii_uppercase(), ordinal);
        }
    }

    // Parse entry table bundles (unused = 0x00, fixed = 0x01..0xFE, moveable = 0xFF).
    let mut exports_by_ordinal = BTreeMap::new();
    let entry_start = ne_off + entry_table_rel;
    let entry_end = (entry_start + entry_table_len).min(bytes.len());
    let mut epos = entry_start;
    let mut next_ordinal: u16 = 1;
    while epos + 2 <= entry_end {
        let count = bytes[epos];
        let seg_indicator = bytes[epos + 1];
        epos += 2;
        if count == 0 {
            break;
        }
        if seg_indicator == 0x00 {
            next_ordinal = next_ordinal.saturating_add(u16::from(count));
        } else if seg_indicator == 0xFF {
            // Moveable entry: 1 byte flags, 2 bytes INT 3Fh, 1 byte seg, 2 bytes offset (6 bytes).
            for _ in 0..count {
                if epos + 6 > entry_end {
                    break;
                }
                let seg_num = u16::from(bytes[epos + 3]);
                let seg_off = read_u16(epos + 4);
                exports_by_ordinal.insert(next_ordinal, (seg_num, seg_off));
                next_ordinal = next_ordinal.saturating_add(1);
                epos += 6;
            }
        } else {
            // Fixed segment entry: 1 byte flags, 2 bytes offset (3 bytes).
            for _ in 0..count {
                if epos + 3 > entry_end {
                    break;
                }
                let seg_off = read_u16(epos + 1);
                exports_by_ordinal.insert(next_ordinal, (u16::from(seg_indicator), seg_off));
                next_ordinal = next_ordinal.saturating_add(1);
                epos += 3;
            }
        }
    }

    Ok(ParsedNeImage {
        module_name,
        entry_cs,
        entry_ip,
        auto_ds,
        segments,
        exports_by_ordinal,
        exports_by_name,
    })
}

/// Windows 16-bit Kernel (`KRNL386.EXE`).
#[derive(Debug, Clone)]
pub struct Krnl386 {
    ldt: BTreeMap<u16, LdtDescriptor>,
    next_ldt_index: u16,
    global_blocks: BTreeMap<u16, GlobalBlock>,
    next_global_linear: u32,
    pub local_heap: LocalHeap64K,
    ini_files: HashMap<String, IniFile>,
    modules: BTreeMap<u16, NeModule>,
    next_hmodule: u16,
    tasks: Vec<Win16Task>,
    next_hinstance: u16,
}

impl Default for Krnl386 {
    fn default() -> Self {
        Self::new()
    }
}

impl Krnl386 {
    /// Creates a new `KRNL386.EXE` instance with default `WIN.INI`, `SYSTEM.INI`,
    /// and built-in `KERNEL`, `USER`, and `GDI` modules.
    pub fn new() -> Self {
        let mut krnl = Self {
            ldt: BTreeMap::new(),
            next_ldt_index: 1,
            global_blocks: BTreeMap::new(),
            next_global_linear: 0x0010_0000,
            local_heap: LocalHeap64K::new(),
            ini_files: HashMap::new(),
            modules: BTreeMap::new(),
            next_hmodule: 0x0100,
            tasks: Vec::new(),
            next_hinstance: 0x0021,
        };

        let win_ini = IniFile::parse(
            "[windows]\r\nload=\r\nrun=\r\nNullPort=None\r\n[Desktop]\r\nWallpaper=(None)\r\nTileWallPaper=0\r\n[fonts]\r\nMS Sans Serif=SSERIFE.FON\r\n",
        );
        let sys_ini = IniFile::parse(
            "[boot]\r\nshell=Explorer.exe\r\nsystem.drv=system.drv\r\ndrivers=mmsystem.dll\r\n[386Enh]\r\ndevice=*vmm\r\ndevice=*ifsmgr\r\ndevice=*configmg\r\n",
        );
        krnl.ini_files.insert(String::from("win.ini"), win_ini);
        krnl.ini_files.insert(String::from("system.ini"), sys_ini);

        krnl.register_builtin_module(
            "KERNEL",
            "C:\\WINDOWS\\SYSTEM\\KRNL386.EXE",
            &[
                (15, "GLOBALALLOC"),
                (17, "GLOBALFREE"),
                (18, "GLOBALLOCK"),
                (19, "GLOBALUNLOCK"),
                (45, "LOADMODULE"),
                (50, "GETPROCADDRESS"),
                (57, "GETPROFILESTRING"),
                (59, "WRITEPROFILESTRING"),
                (166, "WINEXEC"),
                (175, "ALLOCSELECTOR"),
                (176, "FREESELECTOR"),
            ],
        );
        krnl.register_builtin_module(
            "USER",
            "C:\\WINDOWS\\SYSTEM\\USER.EXE",
            &[
                (1, "MESSAGEBOX"),
                (41, "CREATEWINDOW"),
                (108, "GETMESSAGE"),
                (114, "DISPATCHMESSAGE"),
            ],
        );
        krnl.register_builtin_module(
            "GDI",
            "C:\\WINDOWS\\SYSTEM\\GDI.EXE",
            &[(29, "RECTANGLE"), (33, "TEXTOUT"), (53, "CREATEDC")],
        );
        krnl
    }

    fn register_builtin_module(&mut self, name: &str, path: &str, exports: &[(u16, &str)]) {
        let sel = self.alloc_selector(0).unwrap_or(0x000F);
        let _ = self.selector_access_rights(sel, true, LDT_ACCESS_CODE_RX);
        let hmodule = self.next_hmodule;
        self.next_hmodule += 1;

        let mut by_ord = BTreeMap::new();
        let mut by_name = BTreeMap::new();
        for &(ord, sym) in exports {
            by_ord.insert(ord, (1, ord.wrapping_mul(16)));
            by_name.insert(sym.to_ascii_uppercase(), ord);
        }

        let module = NeModule {
            hmodule,
            name: String::from(name),
            path: String::from(path),
            entry_cs: 1,
            entry_ip: 0,
            auto_ds: 0,
            segments: vec![NeSegment {
                seg_index: 1,
                selector: sel,
                flags: NE_SEG_PRELOAD,
                file_offset: 0,
                length: 0x1000,
                min_alloc: 0x1000,
                data: vec![0xCB; 0x1000],
            }],
            exports_by_ordinal: by_ord,
            exports_by_name: by_name,
            ref_count: 1,
        };
        self.modules.insert(hmodule, module);
    }

    // --- 16-bit LDT Selector Allocator ---

    /// `AllocSelector`: allocates a new 16-bit LDT selector (TI=1, RPL=3).
    /// If `template_selector != 0`, copies its base, limit, and access rights.
    pub fn alloc_selector(&mut self, template_selector: u16) -> Result<u16, Win16Error> {
        let template = if template_selector != 0 {
            Some(
                *self
                    .ldt
                    .get(&template_selector)
                    .ok_or(Win16Error::InvalidSelector(template_selector))?,
            )
        } else {
            None
        };

        let mut tried = 0u32;
        while tried < 8190 {
            let idx = self.next_ldt_index;
            self.next_ldt_index = if idx >= 8191 { 1 } else { idx + 1 };
            let sel = (idx << 3) | 0x0007;
            if !self.ldt.contains_key(&sel) {
                let desc = match template {
                    Some(t) => LdtDescriptor {
                        selector: sel,
                        base: t.base,
                        limit: t.limit,
                        access_rights: t.access_rights,
                        allocated: true,
                    },
                    None => LdtDescriptor {
                        selector: sel,
                        base: 0,
                        limit: 0xFFFF,
                        access_rights: LDT_ACCESS_DATA_RW,
                        allocated: true,
                    },
                };
                self.ldt.insert(sel, desc);
                return Ok(sel);
            }
            tried += 1;
        }
        Err(Win16Error::OutOfSelectors)
    }

    /// `FreeSelector`: frees a previously allocated LDT selector.
    pub fn free_selector(&mut self, selector: u16) -> Result<(), Win16Error> {
        self.ldt
            .remove(&selector)
            .map(|_| ())
            .ok_or(Win16Error::InvalidSelector(selector))
    }

    /// `SetSelectorBase`: sets the 32-bit linear base address of an LDT selector.
    pub fn set_selector_base(&mut self, selector: u16, base: u32) -> Result<(), Win16Error> {
        let desc = self
            .ldt
            .get_mut(&selector)
            .ok_or(Win16Error::InvalidSelector(selector))?;
        desc.base = base;
        Ok(())
    }

    /// `GetSelectorBase`: reads the 32-bit linear base address of an LDT selector.
    pub fn get_selector_base(&self, selector: u16) -> Result<u32, Win16Error> {
        self.ldt
            .get(&selector)
            .map(|d| d.base)
            .ok_or(Win16Error::InvalidSelector(selector))
    }

    /// `SetSelectorLimit`: sets the byte limit of an LDT selector.
    pub fn set_selector_limit(&mut self, selector: u16, limit: u32) -> Result<(), Win16Error> {
        let desc = self
            .ldt
            .get_mut(&selector)
            .ok_or(Win16Error::InvalidSelector(selector))?;
        desc.limit = limit;
        Ok(())
    }

    /// `GetSelectorLimit`: reads the byte limit of an LDT selector.
    pub fn get_selector_limit(&self, selector: u16) -> Result<u32, Win16Error> {
        self.ldt
            .get(&selector)
            .map(|d| d.limit)
            .ok_or(Win16Error::InvalidSelector(selector))
    }

    /// `SelectorAccessRights`: gets (`set == false`) or sets (`set == true`)
    /// the access rights word of an LDT selector.
    pub fn selector_access_rights(
        &mut self,
        selector: u16,
        set: bool,
        rights: u16,
    ) -> Result<u16, Win16Error> {
        let desc = self
            .ldt
            .get_mut(&selector)
            .ok_or(Win16Error::InvalidSelector(selector))?;
        if set {
            desc.access_rights = rights;
        }
        Ok(desc.access_rights)
    }

    // --- Global Heap ---

    /// `GlobalAlloc`: allocates a moveable or fixed global memory block and backs
    /// it with an LDT selector.
    pub fn global_alloc(&mut self, flags: u16, bytes: usize) -> Result<u16, Win16Error> {
        let alloc_len = bytes.max(1);
        let selector = self.alloc_selector(0)?;
        let linear_addr = self.next_global_linear;
        self.next_global_linear = self
            .next_global_linear
            .wrapping_add(((alloc_len as u32) + 0x0FFF) & !0x0FFF);

        self.set_selector_base(selector, linear_addr)?;
        self.set_selector_limit(selector, (alloc_len - 1) as u32)?;

        let fill = if (flags & GMEM_ZEROINIT) != 0 {
            0x00
        } else {
            0xCD
        };
        let handle = selector;
        self.global_blocks.insert(
            handle,
            GlobalBlock {
                handle,
                selector,
                flags,
                lock_count: 0,
                linear_addr,
                data: vec![fill; alloc_len],
            },
        );
        Ok(handle)
    }

    /// `GlobalLock`: increments the lock count and returns a far pointer `(selector, 0)`.
    pub fn global_lock(&mut self, handle: u16) -> Result<(u16, u16), Win16Error> {
        let blk = self
            .global_blocks
            .get_mut(&handle)
            .ok_or(Win16Error::InvalidGlobalHandle(handle))?;
        if (blk.flags & GMEM_MOVEABLE) != 0 {
            blk.lock_count += 1;
        }
        Ok((blk.selector, 0))
    }

    /// `GlobalUnlock`: decrements the lock count and returns `true` if still locked.
    pub fn global_unlock(&mut self, handle: u16) -> Result<bool, Win16Error> {
        let blk = self
            .global_blocks
            .get_mut(&handle)
            .ok_or(Win16Error::InvalidGlobalHandle(handle))?;
        if (blk.flags & GMEM_MOVEABLE) != 0 {
            blk.lock_count = blk.lock_count.saturating_sub(1);
        }
        Ok(blk.lock_count > 0)
    }

    /// `GlobalFree`: frees a global memory block and its backing LDT selector.
    pub fn global_free(&mut self, handle: u16) -> Result<(), Win16Error> {
        if let Some(blk) = self.global_blocks.get(&handle)
            && blk.lock_count > 0
        {
            return Err(Win16Error::BlockStillLocked(handle));
        }
        let blk = self
            .global_blocks
            .remove(&handle)
            .ok_or(Win16Error::InvalidGlobalHandle(handle))?;
        let _ = self.free_selector(blk.selector);
        Ok(())
    }

    /// `GlobalSize`: returns the byte size of a global block.
    pub fn global_size(&self, handle: u16) -> Result<usize, Win16Error> {
        self.global_blocks
            .get(&handle)
            .map(|b| b.data.len())
            .ok_or(Win16Error::InvalidGlobalHandle(handle))
    }

    /// Writes bytes into a global block at `offset`.
    pub fn global_write(
        &mut self,
        handle: u16,
        offset: usize,
        bytes: &[u8],
    ) -> Result<(), Win16Error> {
        let blk = self
            .global_blocks
            .get_mut(&handle)
            .ok_or(Win16Error::InvalidGlobalHandle(handle))?;
        if offset + bytes.len() > blk.data.len() {
            return Err(Win16Error::OutOfBounds);
        }
        blk.data[offset..offset + bytes.len()].copy_from_slice(bytes);
        Ok(())
    }

    /// Reads bytes from a global block at `offset`.
    pub fn global_read(
        &self,
        handle: u16,
        offset: usize,
        len: usize,
    ) -> Result<Vec<u8>, Win16Error> {
        let blk = self
            .global_blocks
            .get(&handle)
            .ok_or(Win16Error::InvalidGlobalHandle(handle))?;
        if offset + len > blk.data.len() {
            return Err(Win16Error::OutOfBounds);
        }
        Ok(blk.data[offset..offset + len].to_vec())
    }

    // --- Profile INI API (`WIN.INI` / `SYSTEM.INI`) ---

    fn normalize_ini_name(file_name: &str) -> String {
        let base = file_name
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(file_name)
            .to_ascii_lowercase();
        if base.is_empty() {
            String::from("win.ini")
        } else {
            base
        }
    }

    /// `GetProfileString`: reads a string from `WIN.INI`.
    pub fn get_profile_string(&self, section: &str, key: &str, default: &str) -> String {
        self.get_private_profile_string(section, key, default, "WIN.INI")
    }

    /// `WriteProfileString`: writes (or deletes when `None`) a key in `WIN.INI`.
    pub fn write_profile_string(&mut self, section: &str, key: &str, value: Option<&str>) {
        self.write_private_profile_string(section, key, value, "WIN.INI");
    }

    /// `GetPrivateProfileString`: reads a string from a named INI file (e.g. `SYSTEM.INI`).
    pub fn get_private_profile_string(
        &self,
        section: &str,
        key: &str,
        default: &str,
        file_name: &str,
    ) -> String {
        let ini_key = Self::normalize_ini_name(file_name);
        self.ini_files
            .get(&ini_key)
            .and_then(|ini| ini.get(section, key))
            .map(String::from)
            .unwrap_or_else(|| String::from(default))
    }

    /// `WritePrivateProfileString`: writes (or deletes when `None`) a key in a named INI file.
    pub fn write_private_profile_string(
        &mut self,
        section: &str,
        key: &str,
        value: Option<&str>,
        file_name: &str,
    ) {
        let ini_key = Self::normalize_ini_name(file_name);
        self.ini_files
            .entry(ini_key)
            .or_default()
            .set(section, key, value);
    }

    /// `GetProfileInt`: parses an integer setting from `WIN.INI`.
    pub fn get_profile_int(&self, section: &str, key: &str, default: i32) -> i32 {
        let val = self.get_profile_string(section, key, "");
        val.trim().parse::<i32>().unwrap_or(default)
    }

    // --- NE Module Loader (`LoadModule` / `GetProcAddress`) ---

    /// `LoadModule`: parses an NE executable/DLL image, allocates LDT selectors for
    /// every segment, and registers the module.
    pub fn load_module(&mut self, path: &str, ne_bytes: &[u8]) -> Result<u16, Win16Error> {
        let parsed = parse_ne_image(ne_bytes)?;
        if let Some(existing) = self
            .modules
            .values_mut()
            .find(|m| m.name.eq_ignore_ascii_case(&parsed.module_name))
        {
            existing.ref_count += 1;
            return Ok(existing.hmodule);
        }

        let mut loaded_segments = Vec::with_capacity(parsed.segments.len());
        for mut seg in parsed.segments {
            let sel = self.alloc_selector(0)?;
            let linear = self.next_global_linear;
            self.next_global_linear = self
                .next_global_linear
                .wrapping_add((seg.min_alloc + 0x0FFF) & !0x0FFF);
            self.set_selector_base(sel, linear)?;
            self.set_selector_limit(sel, seg.min_alloc.saturating_sub(1))?;
            let rights = if (seg.flags & NE_SEG_DATA) != 0 {
                LDT_ACCESS_DATA_RW
            } else {
                LDT_ACCESS_CODE_RX
            };
            self.selector_access_rights(sel, true, rights)?;
            seg.selector = sel;
            loaded_segments.push(seg);
        }

        let hmodule = self.next_hmodule;
        self.next_hmodule += 1;
        self.modules.insert(
            hmodule,
            NeModule {
                hmodule,
                name: parsed.module_name,
                path: String::from(path),
                entry_cs: parsed.entry_cs,
                entry_ip: parsed.entry_ip,
                auto_ds: parsed.auto_ds,
                segments: loaded_segments,
                exports_by_ordinal: parsed.exports_by_ordinal,
                exports_by_name: parsed.exports_by_name,
                ref_count: 1,
            },
        );
        Ok(hmodule)
    }

    /// `GetModuleHandle`: returns the `HMODULE` of a loaded Win16 module by name.
    pub fn get_module_handle(&self, name: &str) -> Option<u16> {
        let stripped = name
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(name)
            .split('.')
            .next()
            .unwrap_or(name);
        self.modules
            .values()
            .find(|m| m.name.eq_ignore_ascii_case(stripped) || m.path.eq_ignore_ascii_case(name))
            .map(|m| m.hmodule)
    }

    /// `GetProcAddress` by ordinal: returns a 16:16 far pointer `(selector, offset)`.
    pub fn get_proc_address_by_ordinal(
        &self,
        hmodule: u16,
        ordinal: u16,
    ) -> Result<(u16, u16), Win16Error> {
        let module = self
            .modules
            .get(&hmodule)
            .ok_or_else(|| Win16Error::ModuleNotFound(format!("hmodule={hmodule:#06x}")))?;
        let &(seg_1based, offset) = module
            .exports_by_ordinal
            .get(&ordinal)
            .ok_or_else(|| Win16Error::ExportNotFound(format!("@{ordinal}")))?;
        let seg = module
            .segments
            .iter()
            .find(|s| s.seg_index == seg_1based)
            .ok_or_else(|| Win16Error::ExportNotFound(format!("segment {seg_1based}")))?;
        Ok((seg.selector, offset))
    }

    /// `GetProcAddress` by export name: resolves name -> ordinal -> `(selector, offset)`.
    pub fn get_proc_address_by_name(
        &self,
        hmodule: u16,
        name: &str,
    ) -> Result<(u16, u16), Win16Error> {
        let module = self
            .modules
            .get(&hmodule)
            .ok_or_else(|| Win16Error::ModuleNotFound(format!("hmodule={hmodule:#06x}")))?;
        let ordinal = *module
            .exports_by_name
            .get(&name.to_ascii_uppercase())
            .ok_or_else(|| Win16Error::ExportNotFound(String::from(name)))?;
        self.get_proc_address_by_ordinal(hmodule, ordinal)
    }

    /// Returns a reference to a loaded `NeModule`.
    pub fn get_module(&self, hmodule: u16) -> Option<&NeModule> {
        self.modules.get(&hmodule)
    }

    /// `FreeModule`: decrements reference count and unloads segment selectors when it hits 0.
    pub fn free_module(&mut self, hmodule: u16) -> Result<(), Win16Error> {
        let should_remove = {
            let module = self
                .modules
                .get_mut(&hmodule)
                .ok_or_else(|| Win16Error::ModuleNotFound(format!("hmodule={hmodule:#06x}")))?;
            module.ref_count = module.ref_count.saturating_sub(1);
            module.ref_count == 0
        };
        if should_remove && let Some(module) = self.modules.remove(&hmodule) {
            for seg in module.segments {
                let _ = self.free_selector(seg.selector);
            }
        }
        Ok(())
    }

    // --- WinExec ---

    /// `WinExec`: launches a Win16 command line and returns `HINSTANCE > 31` on success,
    /// or a Win16 error code (`<= 31`) on failure.
    pub fn win_exec(&mut self, cmd_line: &str, cmd_show: u16) -> u16 {
        let trimmed = cmd_line.trim();
        if trimmed.is_empty() {
            return WINEXEC_ERR_FILE_NOT_FOUND;
        }
        let (exe, args) = if let Some(rest) = trimmed.strip_prefix('"') {
            match rest.find('"') {
                Some(end) => (&rest[..end], rest[end + 1..].trim()),
                None => return WINEXEC_ERR_PATH_NOT_FOUND,
            }
        } else {
            match trimmed.find(char::is_whitespace) {
                Some(sp) => (&trimmed[..sp], trimmed[sp..].trim()),
                None => (trimmed, ""),
            }
        };

        if exe.is_empty() {
            return WINEXEC_ERR_FILE_NOT_FOUND;
        }

        let hinstance = self.next_hinstance;
        self.next_hinstance = self.next_hinstance.saturating_add(1).max(32);
        self.tasks.push(Win16Task {
            hinstance,
            executable: String::from(exe),
            arguments: String::from(args),
            cmd_show,
        });
        hinstance
    }

    /// Lists all tasks launched through `WinExec`.
    pub fn launched_tasks(&self) -> &[Win16Task] {
        &self.tasks
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Helper that builds a minimal valid MZ+NE binary with 2 segments, 2 named exports,
    /// and a fixed entry table bundle.
    fn build_synthetic_ne_dll() -> Vec<u8> {
        let mut buf = vec![0u8; 0x300];
        // MZ stub + e_lfanew = 0x40.
        buf[0..2].copy_from_slice(b"MZ");
        buf[0x3C..0x40].copy_from_slice(&0x40u32.to_le_bytes());

        let ne = 0x40usize;
        buf[ne..ne + 2].copy_from_slice(b"NE");
        // Entry table at rel 0x70, length 8.
        buf[ne + 0x04..ne + 0x06].copy_from_slice(&0x0070u16.to_le_bytes());
        buf[ne + 0x06..ne + 0x08].copy_from_slice(&0x0008u16.to_le_bytes());
        // Auto DS = segment 2, entry CS:IP = 1:0x0010.
        buf[ne + 0x0E..ne + 0x10].copy_from_slice(&2u16.to_le_bytes());
        buf[ne + 0x14..ne + 0x16].copy_from_slice(&0x0010u16.to_le_bytes());
        buf[ne + 0x16..ne + 0x18].copy_from_slice(&1u16.to_le_bytes());
        // 2 segments, segment table at rel 0x40, resident name table at rel 0x50.
        buf[ne + 0x1C..ne + 0x1E].copy_from_slice(&2u16.to_le_bytes());
        buf[ne + 0x22..ne + 0x24].copy_from_slice(&0x0040u16.to_le_bytes());
        buf[ne + 0x26..ne + 0x28].copy_from_slice(&0x0050u16.to_le_bytes());
        // Alignment shift = 4 (16-byte sectors).
        buf[ne + 0x32..ne + 0x34].copy_from_slice(&4u16.to_le_bytes());

        // Segment 1 (CODE): sector 0x10 (0x100), len 0x20, flags 0x0040, min_alloc 0x40.
        let s1 = ne + 0x40;
        buf[s1..s1 + 2].copy_from_slice(&0x0010u16.to_le_bytes());
        buf[s1 + 2..s1 + 4].copy_from_slice(&0x0020u16.to_le_bytes());
        buf[s1 + 4..s1 + 6].copy_from_slice(&NE_SEG_PRELOAD.to_le_bytes());
        buf[s1 + 6..s1 + 8].copy_from_slice(&0x0040u16.to_le_bytes());

        // Segment 2 (DATA): sector 0x12 (0x120), len 0x10, flags DATA, min_alloc 0x20.
        let s2 = ne + 0x48;
        buf[s2..s2 + 2].copy_from_slice(&0x0012u16.to_le_bytes());
        buf[s2 + 2..s2 + 4].copy_from_slice(&0x0010u16.to_le_bytes());
        buf[s2 + 4..s2 + 6].copy_from_slice(&NE_SEG_DATA.to_le_bytes());
        buf[s2 + 6..s2 + 8].copy_from_slice(&0x0020u16.to_le_bytes());

        // Resident name table at ne + 0x50: module "MYDLL", exports "FOO"@1, "BAR"@2.
        let mut r = ne + 0x50;
        let write_rname = |b: &mut [u8], pos: &mut usize, name: &[u8], ord: u16| {
            b[*pos] = name.len() as u8;
            *pos += 1;
            b[*pos..*pos + name.len()].copy_from_slice(name);
            *pos += name.len();
            b[*pos..*pos + 2].copy_from_slice(&ord.to_le_bytes());
            *pos += 2;
        };
        write_rname(&mut buf, &mut r, b"MYDLL", 0);
        write_rname(&mut buf, &mut r, b"FOO", 1);
        write_rname(&mut buf, &mut r, b"BAR", 2);
        buf[r] = 0;

        // Entry table at ne + 0x70: 2 fixed entries in segment 1 (offsets 0x0000 and 0x0010).
        let e = ne + 0x70;
        buf[e] = 2; // count
        buf[e + 1] = 1; // segment 1
        buf[e + 2] = 0x01; // flags
        buf[e + 3..e + 5].copy_from_slice(&0x0000u16.to_le_bytes());
        buf[e + 5] = 0x01;
        buf[e + 6..e + 8].copy_from_slice(&0x0010u16.to_le_bytes());

        buf[0x100..0x104].copy_from_slice(&[0x55, 0x89, 0xE5, 0xCB]);
        buf[0x120..0x124].copy_from_slice(b"DATA");
        buf
    }

    #[test]
    fn ldt_selectors_global_and_local_heaps() {
        let mut krnl = Krnl386::new();

        // LDT selector allocator.
        let sel = krnl.alloc_selector(0).unwrap();
        assert_eq!(sel & 0x0007, 0x0007);
        krnl.set_selector_base(sel, 0x0020_0000).unwrap();
        krnl.set_selector_limit(sel, 0x7FFF).unwrap();
        assert_eq!(krnl.get_selector_base(sel).unwrap(), 0x0020_0000);
        assert_eq!(krnl.get_selector_limit(sel).unwrap(), 0x7FFF);
        assert_eq!(
            krnl.selector_access_rights(sel, true, LDT_ACCESS_CODE_RX)
                .unwrap(),
            LDT_ACCESS_CODE_RX
        );
        let cloned = krnl.alloc_selector(sel).unwrap();
        assert_eq!(krnl.get_selector_base(cloned).unwrap(), 0x0020_0000);
        krnl.free_selector(cloned).unwrap();
        krnl.free_selector(sel).unwrap();

        // Global heap.
        let gh = krnl.global_alloc(GHND, 256).unwrap();
        let (gsel, goff) = krnl.global_lock(gh).unwrap();
        assert_ne!(gsel, 0);
        assert_eq!(goff, 0);
        krnl.global_write(gh, 0, b"WIN16").unwrap();
        assert_eq!(krnl.global_read(gh, 0, 5).unwrap(), b"WIN16");
        assert!(krnl.global_free(gh).is_err());
        assert!(!krnl.global_unlock(gh).unwrap());
        krnl.global_free(gh).unwrap();

        // Local 64 KiB DS heap.
        let lh = krnl.local_heap.local_alloc(LHND, 64).unwrap();
        let near_ptr = krnl.local_heap.local_lock(lh).unwrap();
        krnl.local_heap.write_ds(near_ptr, b"DS_HEAP").unwrap();
        assert_eq!(krnl.local_heap.read_ds(near_ptr, 7).unwrap(), b"DS_HEAP");
        assert_eq!(krnl.local_heap.local_size(lh).unwrap(), 64);
        krnl.local_heap.local_unlock(lh).unwrap();
        krnl.local_heap.local_free(lh).unwrap();
    }

    #[test]
    fn ini_profiles_ne_loader_and_winexec() {
        let mut krnl = Krnl386::new();

        // WIN.INI / SYSTEM.INI.
        assert_eq!(
            krnl.get_private_profile_string("boot", "shell", "", "SYSTEM.INI"),
            "Explorer.exe"
        );
        krnl.write_profile_string("Desktop", "Wallpaper", Some("CLOUDS.BMP"));
        assert_eq!(
            krnl.get_profile_string("Desktop", "Wallpaper", ""),
            "CLOUDS.BMP"
        );

        // NE module loader + ordinal/name export resolution.
        let dll = build_synthetic_ne_dll();
        let hmod = krnl.load_module("C:\\WINDOWS\\MYDLL.DLL", &dll).unwrap();
        assert_eq!(krnl.get_module_handle("MYDLL"), Some(hmod));
        let (cs1, off1) = krnl.get_proc_address_by_name(hmod, "FOO").unwrap();
        let (cs2, off2) = krnl.get_proc_address_by_ordinal(hmod, 2).unwrap();
        assert_eq!(cs1, cs2);
        assert_eq!(off1, 0x0000);
        assert_eq!(off2, 0x0010);
        krnl.free_module(hmod).unwrap();

        // WinExec.
        let hinst = krnl.win_exec("NOTEPAD.EXE README.TXT", 1);
        assert!(hinst > 31);
        assert_eq!(krnl.launched_tasks().len(), 1);
        assert_eq!(krnl.launched_tasks()[0].executable, "NOTEPAD.EXE");
        assert_eq!(krnl.launched_tasks()[0].arguments, "README.TXT");
    }
}
