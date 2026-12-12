//! `dbghelp.dll` Windows Minidump (`MDMP`) binary writer, x86 EBP frame-pointer
//! stack walker (`stack_walk_x86`), and symbol address lookup table (`SymFromAddr`).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use super::werfault::X86Registers;

// ---------------------------------------------------------------------------
// Windows Minidump Format Constants
// ---------------------------------------------------------------------------

/// `"MDMP"` signature in little-endian (`0x504D444D`).
pub const MINIDUMP_SIGNATURE: u32 = 0x504D_444D;
/// Standard Windows Minidump version (`0xA793`).
pub const MINIDUMP_VERSION: u32 = 0x0000_A793;

pub const THREAD_LIST_STREAM: u32 = 3;
pub const MODULE_LIST_STREAM: u32 = 4;
pub const MEMORY_LIST_STREAM: u32 = 5;
pub const EXCEPTION_STREAM: u32 = 6;
pub const SYSTEM_INFO_STREAM: u32 = 7;

pub const PROCESSOR_ARCHITECTURE_INTEL: u16 = 0;
pub const PROCESSOR_ARCHITECTURE_AMD64: u16 = 9;

pub const VER_PLATFORM_WIN32_NT: u32 = 2;
pub const VER_NT_WORKSTATION: u8 = 1;

pub const MINIDUMP_NORMAL: u64 = 0x0000_0000;
pub const MINIDUMP_WITH_DATA_SEGS: u64 = 0x0000_0001;
pub const MINIDUMP_WITH_FULL_MEMORY: u64 = 0x0000_0002;

/// Size of the x86 32-bit Windows `CONTEXT` structure (`CONTEXT_FULL`).
pub const X86_CONTEXT_SIZE: usize = 716;
pub const CONTEXT_I386: u32 = 0x0001_0000;
pub const CONTEXT_CONTROL: u32 = CONTEXT_I386 | 0x0001;
pub const CONTEXT_INTEGER: u32 = CONTEXT_I386 | 0x0002;
pub const CONTEXT_SEGMENTS: u32 = CONTEXT_I386 | 0x0004;
pub const CONTEXT_FULL: u32 = CONTEXT_CONTROL | CONTEXT_INTEGER | CONTEXT_SEGMENTS;

pub const VS_FFI_SIGNATURE: u32 = 0xFEEF_04BD;
pub const VS_FFI_STRUCVERSION: u32 = 0x0001_0000;

// ---------------------------------------------------------------------------
// Minidump Input Structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinidumpSystemInfo {
    pub processor_architecture: u16,
    pub processor_level: u16,
    pub processor_revision: u16,
    pub number_of_processors: u8,
    pub product_type: u8,
    pub major_version: u32,
    pub minor_version: u32,
    pub build_number: u32,
    pub platform_id: u32,
    pub csd_version: String,
    pub suite_mask: u16,
    pub cpu_vendor: [u8; 12],
}

impl Default for MinidumpSystemInfo {
    fn default() -> Self {
        Self {
            processor_architecture: PROCESSOR_ARCHITECTURE_INTEL,
            processor_level: 6,
            processor_revision: 0x0F06,
            number_of_processors: 1,
            product_type: VER_NT_WORKSTATION,
            major_version: 10,
            minor_version: 0,
            build_number: 19045,
            platform_id: VER_PLATFORM_WIN32_NT,
            csd_version: String::new(),
            suite_mask: 0x0100,
            cpu_vendor: *b"GenuineIntel",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinidumpExceptionInfo {
    pub thread_id: u32,
    pub exception_code: u32,
    pub exception_flags: u32,
    pub exception_address: u64,
    pub parameters: Vec<u64>,
    pub registers: X86Registers,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinidumpModuleInfo {
    pub base_of_image: u64,
    pub size_of_image: u32,
    pub checksum: u32,
    pub time_date_stamp: u32,
    pub module_name: String,
    pub file_version_ms: u32,
    pub file_version_ls: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinidumpThreadInfo {
    pub thread_id: u32,
    pub suspend_count: u32,
    pub priority_class: u32,
    pub priority: u32,
    pub teb: u64,
    pub stack_start: u64,
    pub stack_bytes: Vec<u8>,
    pub registers: X86Registers,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinidumpMemoryRange {
    pub start_address: u64,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinidumpSpec {
    pub timestamp: u32,
    pub flags: u64,
    pub system_info: MinidumpSystemInfo,
    pub exception: Option<MinidumpExceptionInfo>,
    pub modules: Vec<MinidumpModuleInfo>,
    pub threads: Vec<MinidumpThreadInfo>,
    pub memory_ranges: Vec<MinidumpMemoryRange>,
}

impl Default for MinidumpSpec {
    fn default() -> Self {
        Self {
            timestamp: 0,
            flags: MINIDUMP_NORMAL,
            system_info: MinidumpSystemInfo::default(),
            exception: None,
            modules: Vec::new(),
            threads: Vec::new(),
            memory_ranges: Vec::new(),
        }
    }
}

// ---------------------------------------------------------------------------
// Parsed Header / Directory (for validation and tooling)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinidumpHeader {
    pub signature: u32,
    pub version: u32,
    pub number_of_streams: u32,
    pub stream_directory_rva: u32,
    pub checksum: u32,
    pub time_date_stamp: u32,
    pub flags: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MinidumpDirectoryEntry {
    pub stream_type: u32,
    pub data_size: u32,
    pub rva: u32,
}

// ---------------------------------------------------------------------------
// Minidump Binary Writer (`MiniDumpWriteDump`)
// ---------------------------------------------------------------------------

/// Encodes a complete Windows Minidump (`MDMP`) binary image containing:
/// `MINIDUMP_HEADER`, `MINIDUMP_DIRECTORY`, `SystemInfoStream`, `ExceptionStream` (when present),
/// `ModuleListStream`, `ThreadListStream`, and `MemoryListStream`.
pub fn write_minidump(spec: &MinidumpSpec) -> Vec<u8> {
    let mut stream_count: u32 = 4; // SystemInfo, ModuleList, ThreadList, MemoryList
    if spec.exception.is_some() {
        stream_count += 1;
    }

    let header_size = 32usize;
    let dir_size = (stream_count as usize) * 12;
    let mut buf = vec![0u8; header_size + dir_size];

    // Write MINIDUMP_HEADER
    write_u32_at(&mut buf, 0, MINIDUMP_SIGNATURE);
    write_u32_at(&mut buf, 4, MINIDUMP_VERSION);
    write_u32_at(&mut buf, 8, stream_count);
    write_u32_at(&mut buf, 12, header_size as u32);
    write_u32_at(&mut buf, 16, 0); // CheckSum
    write_u32_at(&mut buf, 20, spec.timestamp);
    write_u64_at(&mut buf, 24, spec.flags);

    let mut directory: Vec<MinidumpDirectoryEntry> = Vec::with_capacity(stream_count as usize);

    // 1. SystemInfoStream (56 bytes)
    let csd_rva = append_minidump_string(&mut buf, &spec.system_info.csd_version);
    align4(&mut buf);
    let sys_rva = buf.len() as u32;
    let sys_start = buf.len();
    buf.extend_from_slice(&spec.system_info.processor_architecture.to_le_bytes());
    buf.extend_from_slice(&spec.system_info.processor_level.to_le_bytes());
    buf.extend_from_slice(&spec.system_info.processor_revision.to_le_bytes());
    buf.push(spec.system_info.number_of_processors);
    buf.push(spec.system_info.product_type);
    buf.extend_from_slice(&spec.system_info.major_version.to_le_bytes());
    buf.extend_from_slice(&spec.system_info.minor_version.to_le_bytes());
    buf.extend_from_slice(&spec.system_info.build_number.to_le_bytes());
    buf.extend_from_slice(&spec.system_info.platform_id.to_le_bytes());
    buf.extend_from_slice(&csd_rva.to_le_bytes());
    buf.extend_from_slice(&spec.system_info.suite_mask.to_le_bytes());
    buf.extend_from_slice(&0u16.to_le_bytes()); // Reserved2
    // CPU_INFORMATION union (24 bytes): VendorId[3] (12B) + VersionInfo + FeatureInfo + AMDExt
    buf.extend_from_slice(&spec.system_info.cpu_vendor);
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());
    buf.extend_from_slice(&0u32.to_le_bytes());
    let sys_size = (buf.len() - sys_start) as u32;
    debug_assert_eq!(sys_size, 56);
    directory.push(MinidumpDirectoryEntry {
        stream_type: SYSTEM_INFO_STREAM,
        data_size: sys_size,
        rva: sys_rva,
    });

    // 2. ExceptionStream (168 bytes)
    if let Some(exc) = &spec.exception {
        align4(&mut buf);
        let ctx_rva = buf.len() as u32;
        let ctx_bytes = encode_x86_context(&exc.registers);
        buf.extend_from_slice(&ctx_bytes);

        align4(&mut buf);
        let exc_rva = buf.len() as u32;
        let exc_start = buf.len();
        buf.extend_from_slice(&exc.thread_id.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes()); // __alignment
        // MINIDUMP_EXCEPTION (152 bytes)
        buf.extend_from_slice(&exc.exception_code.to_le_bytes());
        buf.extend_from_slice(&exc.exception_flags.to_le_bytes());
        buf.extend_from_slice(&0u64.to_le_bytes()); // ExceptionRecord
        buf.extend_from_slice(&exc.exception_address.to_le_bytes());
        let num_params = exc.parameters.len().min(15) as u32;
        buf.extend_from_slice(&num_params.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes()); // __unusedAlignment
        for i in 0..15usize {
            let val = exc.parameters.get(i).copied().unwrap_or(0);
            buf.extend_from_slice(&val.to_le_bytes());
        }
        // ThreadContext MINIDUMP_LOCATION_DESCRIPTOR (DataSize, Rva)
        buf.extend_from_slice(&(ctx_bytes.len() as u32).to_le_bytes());
        buf.extend_from_slice(&ctx_rva.to_le_bytes());
        let exc_size = (buf.len() - exc_start) as u32;
        debug_assert_eq!(exc_size, 168);
        directory.push(MinidumpDirectoryEntry {
            stream_type: EXCEPTION_STREAM,
            data_size: exc_size,
            rva: exc_rva,
        });
    }

    // 3. ModuleListStream (4 + 108 * N bytes)
    let mut module_name_rvas = Vec::with_capacity(spec.modules.len());
    for m in &spec.modules {
        module_name_rvas.push(append_minidump_string(&mut buf, &m.module_name));
    }
    align4(&mut buf);
    let mod_rva = buf.len() as u32;
    let mod_start = buf.len();
    buf.extend_from_slice(&(spec.modules.len() as u32).to_le_bytes());
    for (m, &name_rva) in spec.modules.iter().zip(module_name_rvas.iter()) {
        buf.extend_from_slice(&m.base_of_image.to_le_bytes());
        buf.extend_from_slice(&m.size_of_image.to_le_bytes());
        buf.extend_from_slice(&m.checksum.to_le_bytes());
        buf.extend_from_slice(&m.time_date_stamp.to_le_bytes());
        buf.extend_from_slice(&name_rva.to_le_bytes());
        // VS_FIXEDFILEINFO (52 bytes)
        buf.extend_from_slice(&VS_FFI_SIGNATURE.to_le_bytes());
        buf.extend_from_slice(&VS_FFI_STRUCVERSION.to_le_bytes());
        buf.extend_from_slice(&m.file_version_ms.to_le_bytes());
        buf.extend_from_slice(&m.file_version_ls.to_le_bytes());
        buf.extend_from_slice(&m.file_version_ms.to_le_bytes());
        buf.extend_from_slice(&m.file_version_ls.to_le_bytes());
        buf.extend_from_slice(&0x3Fu32.to_le_bytes()); // FileFlagsMask
        buf.extend_from_slice(&0u32.to_le_bytes()); // FileFlags
        buf.extend_from_slice(&0x0004_0004u32.to_le_bytes()); // VOS_NT_WINDOWS32
        buf.extend_from_slice(&1u32.to_le_bytes()); // VFT_APP
        buf.extend_from_slice(&0u32.to_le_bytes()); // FileSubtype
        buf.extend_from_slice(&0u32.to_le_bytes()); // FileDateMS
        buf.extend_from_slice(&0u32.to_le_bytes()); // FileDateLS
        // CvRecord (8 bytes), MiscRecord (8 bytes), Reserved0 (8 bytes), Reserved1 (8 bytes)
        buf.extend_from_slice(&[0u8; 32]);
    }
    let mod_size = (buf.len() - mod_start) as u32;
    debug_assert_eq!(mod_size as usize, 4 + spec.modules.len() * 108);
    directory.push(MinidumpDirectoryEntry {
        stream_type: MODULE_LIST_STREAM,
        data_size: mod_size,
        rva: mod_rva,
    });

    // 4. ThreadListStream (4 + 48 * N bytes)
    let mut thread_payloads = Vec::with_capacity(spec.threads.len());
    for t in &spec.threads {
        align4(&mut buf);
        let stack_rva = buf.len() as u32;
        buf.extend_from_slice(&t.stack_bytes);
        align4(&mut buf);
        let ctx_rva = buf.len() as u32;
        let ctx_bytes = encode_x86_context(&t.registers);
        buf.extend_from_slice(&ctx_bytes);
        thread_payloads.push((stack_rva, t.stack_bytes.len() as u32, ctx_rva, ctx_bytes.len() as u32));
    }
    align4(&mut buf);
    let thr_rva = buf.len() as u32;
    let thr_start = buf.len();
    buf.extend_from_slice(&(spec.threads.len() as u32).to_le_bytes());
    for (t, &(stack_rva, stack_len, ctx_rva, ctx_len)) in
        spec.threads.iter().zip(thread_payloads.iter())
    {
        buf.extend_from_slice(&t.thread_id.to_le_bytes());
        buf.extend_from_slice(&t.suspend_count.to_le_bytes());
        buf.extend_from_slice(&t.priority_class.to_le_bytes());
        buf.extend_from_slice(&t.priority.to_le_bytes());
        buf.extend_from_slice(&t.teb.to_le_bytes());
        // Stack: MINIDUMP_MEMORY_DESCRIPTOR (16 bytes)
        buf.extend_from_slice(&t.stack_start.to_le_bytes());
        buf.extend_from_slice(&stack_len.to_le_bytes());
        buf.extend_from_slice(&stack_rva.to_le_bytes());
        // ThreadContext: MINIDUMP_LOCATION_DESCRIPTOR (8 bytes)
        buf.extend_from_slice(&ctx_len.to_le_bytes());
        buf.extend_from_slice(&ctx_rva.to_le_bytes());
    }
    let thr_size = (buf.len() - thr_start) as u32;
    debug_assert_eq!(thr_size as usize, 4 + spec.threads.len() * 48);
    directory.push(MinidumpDirectoryEntry {
        stream_type: THREAD_LIST_STREAM,
        data_size: thr_size,
        rva: thr_rva,
    });

    // 5. MemoryListStream (4 + 16 * N bytes)
    let mut mem_rvas = Vec::with_capacity(spec.memory_ranges.len());
    for r in &spec.memory_ranges {
        align4(&mut buf);
        let rva = buf.len() as u32;
        buf.extend_from_slice(&r.bytes);
        mem_rvas.push((rva, r.bytes.len() as u32));
    }
    align4(&mut buf);
    let mem_rva = buf.len() as u32;
    let mem_start = buf.len();
    buf.extend_from_slice(&(spec.memory_ranges.len() as u32).to_le_bytes());
    for (r, &(rva, len)) in spec.memory_ranges.iter().zip(mem_rvas.iter()) {
        buf.extend_from_slice(&r.start_address.to_le_bytes());
        buf.extend_from_slice(&len.to_le_bytes());
        buf.extend_from_slice(&rva.to_le_bytes());
    }
    let mem_size = (buf.len() - mem_start) as u32;
    debug_assert_eq!(mem_size as usize, 4 + spec.memory_ranges.len() * 16);
    directory.push(MinidumpDirectoryEntry {
        stream_type: MEMORY_LIST_STREAM,
        data_size: mem_size,
        rva: mem_rva,
    });

    // Patch MINIDUMP_DIRECTORY at offset 32
    for (idx, entry) in directory.iter().enumerate() {
        let base = header_size + idx * 12;
        write_u32_at(&mut buf, base, entry.stream_type);
        write_u32_at(&mut buf, base + 4, entry.data_size);
        write_u32_at(&mut buf, base + 8, entry.rva);
    }

    buf
}

/// Parses and validates the 32-byte `MINIDUMP_HEADER`.
pub fn parse_minidump_header(bytes: &[u8]) -> Option<MinidumpHeader> {
    if bytes.len() < 32 {
        return None;
    }
    let signature = read_u32_at(bytes, 0);
    if signature != MINIDUMP_SIGNATURE {
        return None;
    }
    Some(MinidumpHeader {
        signature,
        version: read_u32_at(bytes, 4),
        number_of_streams: read_u32_at(bytes, 8),
        stream_directory_rva: read_u32_at(bytes, 12),
        checksum: read_u32_at(bytes, 16),
        time_date_stamp: read_u32_at(bytes, 20),
        flags: read_u64_at(bytes, 24),
    })
}

/// Parses the `MINIDUMP_DIRECTORY` entries from a minidump buffer.
pub fn parse_minidump_directory(bytes: &[u8]) -> Option<Vec<MinidumpDirectoryEntry>> {
    let hdr = parse_minidump_header(bytes)?;
    let start = hdr.stream_directory_rva as usize;
    let count = hdr.number_of_streams as usize;
    let end = start.checked_add(count.checked_mul(12)?)?;
    if end > bytes.len() {
        return None;
    }
    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        let off = start + i * 12;
        entries.push(MinidumpDirectoryEntry {
            stream_type: read_u32_at(bytes, off),
            data_size: read_u32_at(bytes, off + 4),
            rva: read_u32_at(bytes, off + 8),
        });
    }
    Some(entries)
}

/// Encodes an x86 32-bit Windows `CONTEXT` structure (716 bytes).
fn encode_x86_context(regs: &X86Registers) -> [u8; X86_CONTEXT_SIZE] {
    let mut ctx = [0u8; X86_CONTEXT_SIZE];
    // ContextFlags at offset 0x00
    write_u32_at(&mut ctx, 0x00, CONTEXT_FULL);
    // Segments: SegGs=0x8C, SegFs=0x90, SegEs=0x94, SegDs=0x98
    write_u32_at(&mut ctx, 0x8C, regs.gs as u32);
    write_u32_at(&mut ctx, 0x90, regs.fs as u32);
    write_u32_at(&mut ctx, 0x94, regs.es as u32);
    write_u32_at(&mut ctx, 0x98, regs.ds as u32);
    // Integer registers: Edi=0x9C, Esi=0xA0, Ebx=0xA4, Edx=0xA8, Ecx=0xAC, Eax=0xB0
    write_u32_at(&mut ctx, 0x9C, regs.edi);
    write_u32_at(&mut ctx, 0xA0, regs.esi);
    write_u32_at(&mut ctx, 0xA4, regs.ebx);
    write_u32_at(&mut ctx, 0xA8, regs.edx);
    write_u32_at(&mut ctx, 0xAC, regs.ecx);
    write_u32_at(&mut ctx, 0xB0, regs.eax);
    // Control registers: Ebp=0xB4, Eip=0xB8, SegCs=0xBC, EFlags=0xC0, Esp=0xC4, SegSs=0xC8
    write_u32_at(&mut ctx, 0xB4, regs.ebp);
    write_u32_at(&mut ctx, 0xB8, regs.eip);
    write_u32_at(&mut ctx, 0xBC, regs.cs as u32);
    write_u32_at(&mut ctx, 0xC0, regs.eflags);
    write_u32_at(&mut ctx, 0xC4, regs.esp);
    write_u32_at(&mut ctx, 0xC8, regs.ss as u32);
    ctx
}

/// Appends a `MINIDUMP_STRING` (`u32` byte length excluding NUL + UTF-16LE + NUL) and returns its RVA.
fn append_minidump_string(buf: &mut Vec<u8>, s: &str) -> u32 {
    align4(buf);
    let rva = buf.len() as u32;
    let utf16: Vec<u16> = s.encode_utf16().collect();
    let byte_len = (utf16.len() * 2) as u32;
    buf.extend_from_slice(&byte_len.to_le_bytes());
    for unit in utf16 {
        buf.extend_from_slice(&unit.to_le_bytes());
    }
    buf.extend_from_slice(&0u16.to_le_bytes());
    rva
}

// ---------------------------------------------------------------------------
// Symbol Address Lookup Table (`SymFromAddr`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SymbolEntry {
    pub module: String,
    pub name: String,
    pub address: u64,
    pub size: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedSymbol {
    pub module: String,
    pub name: String,
    pub symbol_address: u64,
    pub displacement: u64,
}

impl fmt::Display for ResolvedSymbol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.displacement == 0 {
            write!(f, "{}!{}", self.module, self.name)
        } else {
            write!(f, "{}!{}+0x{:x}", self.module, self.name, self.displacement)
        }
    }
}

/// Address-indexed symbol table implementing `SymFromAddr`.
#[derive(Debug, Clone, Default)]
pub struct SymbolTable {
    entries: BTreeMap<u64, SymbolEntry>,
}

impl SymbolTable {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a symbol at `address` with optional `size` (0 = unbounded until next symbol).
    pub fn add_symbol(
        &mut self,
        module: impl Into<String>,
        name: impl Into<String>,
        address: u64,
        size: u32,
    ) {
        self.entries.insert(
            address,
            SymbolEntry {
                module: module.into(),
                name: name.into(),
                address,
                size,
            },
        );
    }

    /// `SymFromAddr`: resolves `address` to the nearest preceding symbol (respecting `size` when non-zero).
    pub fn sym_from_addr(&self, address: u64) -> Option<ResolvedSymbol> {
        let (&sym_addr, entry) = self.entries.range(..=address).next_back()?;
        let displacement = address - sym_addr;
        if entry.size > 0 && displacement >= entry.size as u64 {
            return None;
        }
        Some(ResolvedSymbol {
            module: entry.module.clone(),
            name: entry.name.clone(),
            symbol_address: sym_addr,
            displacement,
        })
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

// ---------------------------------------------------------------------------
// x86 Frame-Pointer Stack Walker (`stack_walk_x86`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StackFrameX86 {
    pub frame_index: usize,
    pub ebp: u32,
    pub return_address: u32,
    pub symbol: Option<ResolvedSymbol>,
}

/// Walks an x86 32-bit EBP frame chain starting from `(initial_eip, initial_ebp)`.
///
/// Frame layout at each `ebp`:
/// - `[ebp + 0]` = saved caller `ebp`
/// - `[ebp + 4]` = saved return address
///
/// Stops safely on:
/// - `ebp == 0`
/// - `ebp` outside `stack_bounds` (when `Some((low, high))` is supplied)
/// - unreadable memory (`read_u32` returns `None`)
/// - cycles or non-monotonic frame pointers (`next_ebp <= current_ebp`)
/// - reaching `max_frames`
pub fn stack_walk_x86<F>(
    initial_eip: u32,
    initial_ebp: u32,
    stack_bounds: Option<(u32, u32)>,
    max_frames: usize,
    symbols: Option<&SymbolTable>,
    mut read_u32: F,
) -> Vec<StackFrameX86>
where
    F: FnMut(u32) -> Option<u32>,
{
    let cap = max_frames.min(1024);
    if cap == 0 {
        return Vec::new();
    }

    let mut frames = Vec::new();
    frames.push(StackFrameX86 {
        frame_index: 0,
        ebp: initial_ebp,
        return_address: initial_eip,
        symbol: symbols.and_then(|t| t.sym_from_addr(initial_eip as u64)),
    });

    let mut current_ebp = initial_ebp;
    let mut visited = BTreeSet::new();

    while frames.len() < cap {
        if current_ebp == 0 {
            break;
        }
        if let Some((low, high)) = stack_bounds {
            let end = match current_ebp.checked_add(8) {
                Some(v) => v,
                None => break,
            };
            if current_ebp < low || end > high {
                break;
            }
        }
        if !visited.insert(current_ebp) {
            break;
        }

        let next_ebp = match read_u32(current_ebp) {
            Some(v) => v,
            None => break,
        };
        let ret_addr_ptr = match current_ebp.checked_add(4) {
            Some(v) => v,
            None => break,
        };
        let ret_addr = match read_u32(ret_addr_ptr) {
            Some(v) => v,
            None => break,
        };
        if ret_addr == 0 {
            break;
        }

        frames.push(StackFrameX86 {
            frame_index: frames.len(),
            ebp: next_ebp,
            return_address: ret_addr,
            symbol: symbols.and_then(|t| t.sym_from_addr(ret_addr as u64)),
        });

        // x86 stacks grow downward, so caller EBP must be strictly greater than callee EBP.
        if next_ebp == 0 || next_ebp <= current_ebp {
            break;
        }
        current_ebp = next_ebp;
    }

    frames
}

// ---------------------------------------------------------------------------
// Binary Helpers
// ---------------------------------------------------------------------------

fn align4(buf: &mut Vec<u8>) {
    while buf.len() % 4 != 0 {
        buf.push(0);
    }
}

fn write_u32_at(buf: &mut [u8], offset: usize, val: u32) {
    buf[offset..offset + 4].copy_from_slice(&val.to_le_bytes());
}

fn write_u64_at(buf: &mut [u8], offset: usize, val: u64) {
    buf[offset..offset + 8].copy_from_slice(&val.to_le_bytes());
}

fn read_u32_at(buf: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        buf[offset],
        buf[offset + 1],
        buf[offset + 2],
        buf[offset + 3],
    ])
}

fn read_u64_at(buf: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes([
        buf[offset],
        buf[offset + 1],
        buf[offset + 2],
        buf[offset + 3],
        buf[offset + 4],
        buf[offset + 5],
        buf[offset + 6],
        buf[offset + 7],
    ])
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::werfault::EXCEPTION_ACCESS_VIOLATION;

    #[test]
    fn minidump_writer_encodes_all_five_streams_validly() {
        let mut regs = X86Registers::default();
        regs.eip = 0x0040_1234;
        regs.esp = 0x0012_FF00;
        regs.ebp = 0x0012_FF20;
        regs.eax = 0xDEAD_BEEF;

        let spec = MinidumpSpec {
            timestamp: 1_700_000_000,
            flags: MINIDUMP_NORMAL,
            system_info: MinidumpSystemInfo {
                csd_version: "Service Pack 3".to_string(),
                ..MinidumpSystemInfo::default()
            },
            exception: Some(MinidumpExceptionInfo {
                thread_id: 1004,
                exception_code: EXCEPTION_ACCESS_VIOLATION,
                exception_flags: 0,
                exception_address: 0x0040_1234,
                parameters: vec![0, 0x0000_0000],
                registers: regs,
            }),
            modules: vec![MinidumpModuleInfo {
                base_of_image: 0x0040_0000,
                size_of_image: 0x0002_0000,
                checksum: 0x1234_5678,
                time_date_stamp: 1_699_000_000,
                module_name: "C:\\app\\demo.exe".to_string(),
                file_version_ms: 0x0001_0000,
                file_version_ls: 0x0000_0001,
            }],
            threads: vec![MinidumpThreadInfo {
                thread_id: 1004,
                suspend_count: 0,
                priority_class: 0x20,
                priority: 0,
                teb: 0x7FFD_F000,
                stack_start: 0x0012_FF00,
                stack_bytes: vec![0xAA; 32],
                registers: regs,
            }],
            memory_ranges: vec![MinidumpMemoryRange {
                start_address: 0x0040_1200,
                bytes: vec![0x90, 0x90, 0xCC, 0xC3],
            }],
        };

        let dump = write_minidump(&spec);
        let hdr = parse_minidump_header(&dump).expect("header");
        assert_eq!(hdr.signature, MINIDUMP_SIGNATURE);
        assert_eq!(hdr.version, MINIDUMP_VERSION);
        assert_eq!(hdr.number_of_streams, 5);
        assert_eq!(hdr.stream_directory_rva, 32);

        let dir = parse_minidump_directory(&dump).expect("dir");
        assert_eq!(dir.len(), 5);
        let types: Vec<u32> = dir.iter().map(|e| e.stream_type).collect();
        assert_eq!(
            types,
            vec![
                SYSTEM_INFO_STREAM,
                EXCEPTION_STREAM,
                MODULE_LIST_STREAM,
                THREAD_LIST_STREAM,
                MEMORY_LIST_STREAM
            ]
        );

        // Verify every stream descriptor is within bounds and verify ExceptionStream code.
        for entry in &dir {
            let end = entry.rva as usize + entry.data_size as usize;
            assert!(end <= dump.len());
            if entry.stream_type == EXCEPTION_STREAM {
                assert_eq!(entry.data_size, 168);
                let exc_code = read_u32_at(&dump, entry.rva as usize + 8);
                assert_eq!(exc_code, EXCEPTION_ACCESS_VIOLATION);
            }
            if entry.stream_type == MEMORY_LIST_STREAM {
                let count = read_u32_at(&dump, entry.rva as usize);
                assert_eq!(count, 1);
                let data_len = read_u32_at(&dump, entry.rva as usize + 12) as usize;
                let data_rva = read_u32_at(&dump, entry.rva as usize + 16) as usize;
                assert_eq!(&dump[data_rva..data_rva + data_len], &[0x90, 0x90, 0xCC, 0xC3]);
            }
        }
    }

    #[test]
    fn stack_walk_x86_resolves_symbols_and_guards_cycles() {
        let mut syms = SymbolTable::new();
        syms.add_symbol("demo.exe", "CrashLeaf", 0x0040_1000, 0x100);
        syms.add_symbol("demo.exe", "CallerMid", 0x0040_2000, 0x100);
        syms.add_symbol("kernel32.dll", "BaseThreadInitThunk", 0x7C81_7000, 0x200);

        // Build a synthetic 256-byte stack at 0x0012_FF00..0x0013_0000
        let base = 0x0012_FF00u32;
        let mut stack = vec![0u8; 256];
        let write_word = |mem: &mut [u8], addr: u32, val: u32| {
            let off = (addr - base) as usize;
            mem[off..off + 4].copy_from_slice(&val.to_le_bytes());
        };
        // Frame 0 at ebp=0x0012_FF10 -> next=0x0012_FF40, ret=0x0040_2030 (CallerMid+0x30)
        write_word(&mut stack, 0x0012_FF10, 0x0012_FF40);
        write_word(&mut stack, 0x0012_FF14, 0x0040_2030);
        // Frame 1 at ebp=0x0012_FF40 -> next=0x0012_FF80, ret=0x7C81_7050 (BaseThreadInitThunk+0x50)
        write_word(&mut stack, 0x0012_FF40, 0x0012_FF80);
        write_word(&mut stack, 0x0012_FF44, 0x7C81_7050);
        // Frame 2 at ebp=0x0012_FF80 -> self-cycle back to 0x0012_FF40 (must stop cleanly)
        write_word(&mut stack, 0x0012_FF80, 0x0012_FF40);
        write_word(&mut stack, 0x0012_FF84, 0x7C81_7099);

        let reader = |addr: u32| -> Option<u32> {
            if addr < base || addr + 4 > base + stack.len() as u32 {
                return None;
            }
            let off = (addr - base) as usize;
            Some(u32::from_le_bytes([
                stack[off],
                stack[off + 1],
                stack[off + 2],
                stack[off + 3],
            ]))
        };

        let frames = stack_walk_x86(
            0x0040_1018,
            0x0012_FF10,
            Some((base, base + 256)),
            32,
            Some(&syms),
            reader,
        );
        assert_eq!(frames.len(), 4);
        assert_eq!(
            frames[0].symbol.as_ref().unwrap().to_string(),
            "demo.exe!CrashLeaf+0x18"
        );
        assert_eq!(
            frames[1].symbol.as_ref().unwrap().to_string(),
            "demo.exe!CallerMid+0x30"
        );
        assert_eq!(
            frames[2].symbol.as_ref().unwrap().to_string(),
            "kernel32.dll!BaseThreadInitThunk+0x50"
        );
        // Stopped after detecting non-monotonic next_ebp (0x0012_FF40 <= 0x0012_FF80)
        assert_eq!(frames[3].return_address, 0x7C81_7099);
    }

    #[test]
    fn sym_from_addr_respects_symbol_size() {
        let mut syms = SymbolTable::new();
        syms.add_symbol("ntdll.dll", "NtClose", 0x7C90_D000, 0x20);
        assert_eq!(
            syms.sym_from_addr(0x7C90_D000).unwrap().to_string(),
            "ntdll.dll!NtClose"
        );
        assert_eq!(
            syms.sym_from_addr(0x7C90_D01F).unwrap().to_string(),
            "ntdll.dll!NtClose+0x1f"
        );
        assert!(syms.sym_from_addr(0x7C90_D020).is_none());
    }
}
