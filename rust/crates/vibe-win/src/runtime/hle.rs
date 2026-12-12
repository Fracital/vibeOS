//! x86/x64 HLE thunk address allocator, `dll!Export` and `dll!#Ordinal` registry,
//! calling-convention ABI readers/return fixers (stdcall, cdecl, fastcall, Win64),
//! x86 SEH (`FS:[0]`) chain walking/unwinding, and x64 `.pdata` `RUNTIME_FUNCTION`
//! binary-search unwind lookup.

use std::collections::BTreeMap;

use super::RuntimeError;

/// Default x86 HLE thunk address range (`0xF100_0000`..`0xF1FF_FFFF`).
pub const X86_THUNK_BASE: u64 = 0xF100_0000;
pub const X86_THUNK_LIMIT: u64 = 0xF1FF_FFFF;
pub const X86_THUNK_STRIDE: u64 = 4;

/// Default x64 HLE thunk address range (canonical high user-mode range).
pub const X64_THUNK_BASE: u64 = 0x0000_7FFF_F100_0000;
pub const X64_THUNK_LIMIT: u64 = 0x0000_7FFF_F1FF_FFFF;
pub const X64_THUNK_STRIDE: u64 = 8;

/// Sentinel ending an x86 `FS:[0]` SEH registration chain.
pub const SEH_CHAIN_END: u32 = 0xFFFF_FFFF;

/// x64 `UNWIND_INFO` flags.
pub const UNW_FLAG_NHANDLER: u8 = 0x0;
pub const UNW_FLAG_EHANDLER: u8 = 0x1;
pub const UNW_FLAG_UHANDLER: u8 = 0x2;
pub const UNW_FLAG_CHAININFO: u8 = 0x4;

/// Checks whether an x64 virtual address is 48-bit canonical.
pub const fn is_canonical_x64(addr: u64) -> bool {
    let top = addr >> 47;
    top == 0 || top == 0x1_FFFF
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HleArch {
    X86,
    X64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallingConvention {
    Stdcall,
    Cdecl,
    Fastcall,
    Win64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HleSymbol {
    ByName { dll: String, export: String },
    ByOrdinal { dll: String, ordinal: u16 },
}

impl HleSymbol {
    /// Parses `"dll!Export"` or `"dll!#Ordinal"`.
    pub fn parse(spec: &str) -> Result<Self, RuntimeError> {
        let (dll, rest) = spec.split_once('!').ok_or(RuntimeError::InvalidParam)?;
        let dll = normalize_dll_name(dll);
        if dll.is_empty() || rest.is_empty() {
            return Err(RuntimeError::InvalidParam);
        }
        if let Some(ord_str) = rest.strip_prefix('#') {
            let ordinal = ord_str
                .parse::<u16>()
                .map_err(|_| RuntimeError::InvalidParam)?;
            Ok(Self::ByOrdinal { dll, ordinal })
        } else {
            Ok(Self::ByName {
                dll,
                export: rest.to_string(),
            })
        }
    }
}

pub fn normalize_dll_name(dll: &str) -> String {
    dll.trim().to_ascii_lowercase()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HleThunkEntry {
    pub addr: u64,
    pub arch: HleArch,
    pub dll: String,
    pub export: Option<String>,
    pub ordinal: Option<u16>,
    pub convention: CallingConvention,
    pub arg_count: u8,
}

/// Abstract guest memory view used by ABI helpers, SEH walkers, and `.pdata` lookups.
pub trait HleMemory {
    fn read_u8(&self, addr: u64) -> Result<u8, RuntimeError>;
    fn write_u8(&mut self, addr: u64, value: u8) -> Result<(), RuntimeError>;

    fn read_u16(&self, addr: u64) -> Result<u16, RuntimeError> {
        Ok(u16::from_le_bytes([
            self.read_u8(addr)?,
            self.read_u8(addr + 1)?,
        ]))
    }

    fn read_u32(&self, addr: u64) -> Result<u32, RuntimeError> {
        Ok(u32::from_le_bytes([
            self.read_u8(addr)?,
            self.read_u8(addr + 1)?,
            self.read_u8(addr + 2)?,
            self.read_u8(addr + 3)?,
        ]))
    }

    fn read_u64(&self, addr: u64) -> Result<u64, RuntimeError> {
        Ok(u64::from_le_bytes([
            self.read_u8(addr)?,
            self.read_u8(addr + 1)?,
            self.read_u8(addr + 2)?,
            self.read_u8(addr + 3)?,
            self.read_u8(addr + 4)?,
            self.read_u8(addr + 5)?,
            self.read_u8(addr + 6)?,
            self.read_u8(addr + 7)?,
        ]))
    }

    fn write_u32(&mut self, addr: u64, value: u32) -> Result<(), RuntimeError> {
        for (i, b) in value.to_le_bytes().into_iter().enumerate() {
            self.write_u8(addr + i as u64, b)?;
        }
        Ok(())
    }

    fn write_u64(&mut self, addr: u64, value: u64) -> Result<(), RuntimeError> {
        for (i, b) in value.to_le_bytes().into_iter().enumerate() {
            self.write_u8(addr + i as u64, b)?;
        }
        Ok(())
    }
}

/// Simple contiguous guest memory buffer anchored at `base`.
#[derive(Debug, Clone)]
pub struct VecMemory {
    pub base: u64,
    pub data: Vec<u8>,
}

impl VecMemory {
    pub fn new(base: u64, size: usize) -> Self {
        Self {
            base,
            data: vec![0u8; size],
        }
    }

    pub fn write_slice(&mut self, addr: u64, bytes: &[u8]) -> Result<(), RuntimeError> {
        let off = addr
            .checked_sub(self.base)
            .ok_or(RuntimeError::InvalidParam)? as usize;
        if off + bytes.len() > self.data.len() {
            return Err(RuntimeError::InvalidParam);
        }
        self.data[off..off + bytes.len()].copy_from_slice(bytes);
        Ok(())
    }
}

impl HleMemory for VecMemory {
    fn read_u8(&self, addr: u64) -> Result<u8, RuntimeError> {
        let off = addr
            .checked_sub(self.base)
            .ok_or(RuntimeError::InvalidParam)? as usize;
        self.data.get(off).copied().ok_or(RuntimeError::InvalidParam)
    }

    fn write_u8(&mut self, addr: u64, value: u8) -> Result<(), RuntimeError> {
        let off = addr
            .checked_sub(self.base)
            .ok_or(RuntimeError::InvalidParam)? as usize;
        let slot = self.data.get_mut(off).ok_or(RuntimeError::InvalidParam)?;
        *slot = value;
        Ok(())
    }
}

/// Minimal x86 register snapshot for HLE ABI dispatch.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct X86Regs {
    pub eax: u32,
    pub ebx: u32,
    pub ecx: u32,
    pub edx: u32,
    pub esi: u32,
    pub edi: u32,
    pub ebp: u32,
    pub esp: u32,
    pub eip: u32,
    pub eflags: u32,
    pub fs_base: u32,
}

/// Minimal x64 register snapshot for MS x64 ABI dispatch.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct X64Regs {
    pub rax: u64,
    pub rbx: u64,
    pub rcx: u64,
    pub rdx: u64,
    pub rsi: u64,
    pub rdi: u64,
    pub rbp: u64,
    pub rsp: u64,
    pub r8: u64,
    pub r9: u64,
    pub r10: u64,
    pub r11: u64,
    pub r12: u64,
    pub r13: u64,
    pub r14: u64,
    pub r15: u64,
    pub rip: u64,
    pub rflags: u64,
}

/// Reads `count` arguments for x86 `stdcall`, `cdecl`, or `fastcall`.
/// At thunk entry, `[ESP]` is the return address and `[ESP + 4]` is the first stack argument.
pub fn read_x86_args(
    regs: &X86Regs,
    mem: &dyn HleMemory,
    convention: CallingConvention,
    count: usize,
) -> Result<Vec<u32>, RuntimeError> {
    let mut args = Vec::with_capacity(count);
    match convention {
        CallingConvention::Stdcall | CallingConvention::Cdecl => {
            for i in 0..count {
                let addr = regs.esp.wrapping_add(4 + (i as u32) * 4) as u64;
                args.push(mem.read_u32(addr)?);
            }
        }
        CallingConvention::Fastcall => {
            if count >= 1 {
                args.push(regs.ecx);
            }
            if count >= 2 {
                args.push(regs.edx);
            }
            for i in 2..count {
                let addr = regs.esp.wrapping_add(4 + ((i - 2) as u32) * 4) as u64;
                args.push(mem.read_u32(addr)?);
            }
        }
        CallingConvention::Win64 => return Err(RuntimeError::Unsupported),
    }
    Ok(args)
}

/// Completes an x86 HLE call: sets `EAX`, pops return address into `EIP`,
/// and adjusts `ESP` according to `stdcall`, `cdecl`, or `fastcall`.
pub fn return_x86(
    regs: &mut X86Regs,
    mem: &dyn HleMemory,
    convention: CallingConvention,
    ret_val: u32,
    arg_count: u8,
) -> Result<u32, RuntimeError> {
    let ret_addr = mem.read_u32(regs.esp as u64)?;
    regs.eax = ret_val;
    regs.eip = ret_addr;
    let stack_cleanup = match convention {
        CallingConvention::Stdcall => 4u32 + (arg_count as u32) * 4,
        CallingConvention::Cdecl => 4u32,
        CallingConvention::Fastcall => 4u32 + (arg_count.saturating_sub(2) as u32) * 4,
        CallingConvention::Win64 => return Err(RuntimeError::Unsupported),
    };
    regs.esp = regs.esp.wrapping_add(stack_cleanup);
    Ok(ret_addr)
}

/// Reads `count` integer/pointer arguments under the x64 Microsoft ABI:
/// `RCX`, `RDX`, `R8`, `R9`, then stack arguments past the 8-byte return address
/// and 32-byte shadow space (`[RSP + 40 + (i - 4) * 8]`).
pub fn read_x64_args(
    regs: &X64Regs,
    mem: &dyn HleMemory,
    count: usize,
) -> Result<Vec<u64>, RuntimeError> {
    let mut args = Vec::with_capacity(count);
    let reg_args = [regs.rcx, regs.rdx, regs.r8, regs.r9];
    for i in 0..count {
        if i < 4 {
            args.push(reg_args[i]);
        } else {
            let stack_off = 8u64 + 32u64 + ((i - 4) as u64) * 8;
            args.push(mem.read_u64(regs.rsp.wrapping_add(stack_off))?);
        }
    }
    Ok(args)
}

/// Completes an x64 Microsoft ABI call: sets `RAX`, pops return address into `RIP`,
/// and advances `RSP` by 8 (caller cleans shadow space and stack args).
pub fn return_x64(
    regs: &mut X64Regs,
    mem: &dyn HleMemory,
    ret_val: u64,
) -> Result<u64, RuntimeError> {
    let ret_addr = mem.read_u64(regs.rsp)?;
    regs.rax = ret_val;
    regs.rip = ret_addr;
    regs.rsp = regs.rsp.wrapping_add(8);
    Ok(ret_addr)
}

/// One node in the x86 `FS:[0]` `EXCEPTION_REGISTRATION_RECORD` chain.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SehRegistration {
    pub record_addr: u32,
    pub next: u32,
    pub handler: u32,
}

/// Walks the x86 `FS:[0]` exception registration chain.
pub fn walk_x86_seh_chain(
    fs_base: u32,
    mem: &dyn HleMemory,
    max_frames: usize,
) -> Result<Vec<SehRegistration>, RuntimeError> {
    let mut frames = Vec::new();
    let mut cur = mem.read_u32(fs_base as u64)?;
    for _ in 0..max_frames {
        if cur == 0 || cur == SEH_CHAIN_END {
            break;
        }
        let next = mem.read_u32(cur as u64)?;
        let handler = mem.read_u32(cur.wrapping_add(4) as u64)?;
        frames.push(SehRegistration {
            record_addr: cur,
            next,
            handler,
        });
        if next == cur {
            break;
        }
        cur = next;
    }
    Ok(frames)
}

/// Unlinks x86 `FS:[0]` SEH registration records up to `target_frame` (like `RtlUnwind`),
/// returning the unwound frames in order and updating `FS:[0]`.
pub fn unwind_x86_seh(
    fs_base: u32,
    target_frame: u32,
    mem: &mut dyn HleMemory,
    max_frames: usize,
) -> Result<Vec<SehRegistration>, RuntimeError> {
    let mut unwound = Vec::new();
    let mut cur = mem.read_u32(fs_base as u64)?;
    for _ in 0..max_frames {
        if cur == 0 || cur == SEH_CHAIN_END || cur == target_frame {
            break;
        }
        let next = mem.read_u32(cur as u64)?;
        let handler = mem.read_u32(cur.wrapping_add(4) as u64)?;
        unwound.push(SehRegistration {
            record_addr: cur,
            next,
            handler,
        });
        mem.write_u32(fs_base as u64, next)?;
        if next == cur {
            break;
        }
        cur = next;
    }
    Ok(unwound)
}

/// x64 `.pdata` `RUNTIME_FUNCTION` entry (12 bytes on disk/memory).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuntimeFunction {
    pub begin_rva: u32,
    pub end_rva: u32,
    pub unwind_info_rva: u32,
}

/// Parsed header of an x64 `UNWIND_INFO` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnwindInfoHeader {
    pub version: u8,
    pub flags: u8,
    pub size_of_prolog: u8,
    pub count_of_codes: u8,
    pub frame_register: u8,
    pub frame_offset: u8,
    pub exception_handler_rva: Option<u32>,
}

/// Parses an x64 `UNWIND_INFO` header from raw bytes.
pub fn parse_unwind_info(bytes: &[u8]) -> Option<UnwindInfoHeader> {
    if bytes.len() < 4 {
        return None;
    }
    let version = bytes[0] & 0x07;
    let flags = (bytes[0] >> 3) & 0x1F;
    let size_of_prolog = bytes[1];
    let count_of_codes = bytes[2];
    let frame_register = bytes[3] & 0x0F;
    let frame_offset = (bytes[3] >> 4) & 0x0F;

    // Unwind codes are 2 bytes each, padded to a 4-byte boundary.
    let aligned_codes = ((count_of_codes as usize) + 1) & !1;
    let handler_off = 4 + aligned_codes * 2;
    let has_handler = (flags & (UNW_FLAG_EHANDLER | UNW_FLAG_UHANDLER)) != 0;
    let exception_handler_rva = if has_handler && handler_off + 4 <= bytes.len() {
        Some(u32::from_le_bytes([
            bytes[handler_off],
            bytes[handler_off + 1],
            bytes[handler_off + 2],
            bytes[handler_off + 3],
        ]))
    } else {
        None
    };

    Some(UnwindInfoHeader {
        version,
        flags,
        size_of_prolog,
        count_of_codes,
        frame_register,
        frame_offset,
        exception_handler_rva,
    })
}

/// Sorted x64 `.pdata` table supporting binary-search lookup by PC.
#[derive(Debug, Clone)]
pub struct PdataTable {
    pub image_base: u64,
    pub entries: Vec<RuntimeFunction>,
}

impl PdataTable {
    pub fn parse(image_base: u64, bytes: &[u8]) -> Self {
        let count = bytes.len() / 12;
        let mut entries = Vec::with_capacity(count);
        for i in 0..count {
            let off = i * 12;
            let begin_rva = u32::from_le_bytes([
                bytes[off],
                bytes[off + 1],
                bytes[off + 2],
                bytes[off + 3],
            ]);
            let end_rva = u32::from_le_bytes([
                bytes[off + 4],
                bytes[off + 5],
                bytes[off + 6],
                bytes[off + 7],
            ]);
            let unwind_info_rva = u32::from_le_bytes([
                bytes[off + 8],
                bytes[off + 9],
                bytes[off + 10],
                bytes[off + 11],
            ]);
            if begin_rva < end_rva {
                entries.push(RuntimeFunction {
                    begin_rva,
                    end_rva,
                    unwind_info_rva,
                });
            }
        }
        entries.sort_by_key(|e| e.begin_rva);
        Self {
            image_base,
            entries,
        }
    }

    pub fn lookup(&self, pc: u64) -> Option<RuntimeFunction> {
        let rel_u64 = pc.checked_sub(self.image_base)?;
        let rel = u32::try_from(rel_u64).ok()?;
        let idx = self
            .entries
            .binary_search_by(|entry| {
                if rel < entry.begin_rva {
                    std::cmp::Ordering::Greater
                } else if rel >= entry.end_rva {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .ok()?;
        Some(self.entries[idx])
    }
}

/// Direct binary search over an in-memory x64 `.pdata` directory.
pub fn lookup_pdata_in_memory(
    image_base: u64,
    pdata_rva: u32,
    pdata_size: u32,
    pc: u64,
    mem: &dyn HleMemory,
) -> Option<RuntimeFunction> {
    if pdata_rva == 0 || pdata_size < 12 {
        return None;
    }
    let rel = u32::try_from(pc.checked_sub(image_base)?).ok()?;
    let table_addr = image_base.checked_add(pdata_rva as u64)?;
    let mut lo: usize = 0;
    let mut hi: usize = (pdata_size as usize) / 12;
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        let entry_addr = table_addr + (mid as u64) * 12;
        let begin_rva = mem.read_u32(entry_addr).ok()?;
        let end_rva = mem.read_u32(entry_addr + 4).ok()?;
        if rel < begin_rva {
            hi = mid;
        } else if rel >= end_rva {
            lo = mid + 1;
        } else {
            let unwind_info_rva = mem.read_u32(entry_addr + 8).ok()?;
            return Some(RuntimeFunction {
                begin_rva,
                end_rva,
                unwind_info_rva,
            });
        }
    }
    None
}

/// Central x86/x64 HLE thunk dispatcher and symbol/unwind registry.
#[derive(Debug, Clone)]
pub struct HleDispatcher {
    next_x86_thunk: u64,
    next_x64_thunk: u64,
    thunks_by_addr: BTreeMap<u64, HleThunkEntry>,
    /// `(arch_key, dll_lower, export_name)` -> thunk address
    by_name: BTreeMap<(u8, String, String), u64>,
    /// `(arch_key, dll_lower, ordinal)` -> thunk address
    by_ordinal: BTreeMap<(u8, String, u16), u64>,
    pdata_modules: BTreeMap<u64, PdataTable>,
}

impl Default for HleDispatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl HleDispatcher {
    pub fn new() -> Self {
        Self {
            next_x86_thunk: X86_THUNK_BASE,
            next_x64_thunk: X64_THUNK_BASE,
            thunks_by_addr: BTreeMap::new(),
            by_name: BTreeMap::new(),
            by_ordinal: BTreeMap::new(),
            pdata_modules: BTreeMap::new(),
        }
    }

    fn arch_key(arch: HleArch) -> u8 {
        match arch {
            HleArch::X86 => 0,
            HleArch::X64 => 1,
        }
    }

    fn alloc_thunk_addr(&mut self, arch: HleArch) -> Result<u64, RuntimeError> {
        match arch {
            HleArch::X86 => {
                if self.next_x86_thunk > X86_THUNK_LIMIT {
                    return Err(RuntimeError::OutOfMemory);
                }
                let addr = self.next_x86_thunk;
                self.next_x86_thunk += X86_THUNK_STRIDE;
                Ok(addr)
            }
            HleArch::X64 => {
                if self.next_x64_thunk > X64_THUNK_LIMIT || !is_canonical_x64(self.next_x64_thunk) {
                    return Err(RuntimeError::OutOfMemory);
                }
                let addr = self.next_x64_thunk;
                self.next_x64_thunk += X64_THUNK_STRIDE;
                Ok(addr)
            }
        }
    }

    pub fn register_export(
        &mut self,
        arch: HleArch,
        dll: &str,
        export: &str,
        convention: CallingConvention,
        arg_count: u8,
    ) -> Result<u64, RuntimeError> {
        let dll_norm = normalize_dll_name(dll);
        let key = (Self::arch_key(arch), dll_norm.clone(), export.to_string());
        if let Some(&existing) = self.by_name.get(&key) {
            return Ok(existing);
        }
        let addr = self.alloc_thunk_addr(arch)?;
        self.by_name.insert(key, addr);
        self.thunks_by_addr.insert(
            addr,
            HleThunkEntry {
                addr,
                arch,
                dll: dll_norm,
                export: Some(export.to_string()),
                ordinal: None,
                convention,
                arg_count,
            },
        );
        Ok(addr)
    }

    pub fn register_ordinal(
        &mut self,
        arch: HleArch,
        dll: &str,
        ordinal: u16,
        convention: CallingConvention,
        arg_count: u8,
    ) -> Result<u64, RuntimeError> {
        let dll_norm = normalize_dll_name(dll);
        let key = (Self::arch_key(arch), dll_norm.clone(), ordinal);
        if let Some(&existing) = self.by_ordinal.get(&key) {
            return Ok(existing);
        }
        let addr = self.alloc_thunk_addr(arch)?;
        self.by_ordinal.insert(key, addr);
        self.thunks_by_addr.insert(
            addr,
            HleThunkEntry {
                addr,
                arch,
                dll: dll_norm,
                export: None,
                ordinal: Some(ordinal),
                convention,
                arg_count,
            },
        );
        Ok(addr)
    }

    pub fn register_symbol(
        &mut self,
        arch: HleArch,
        spec: &str,
        convention: CallingConvention,
        arg_count: u8,
    ) -> Result<u64, RuntimeError> {
        match HleSymbol::parse(spec)? {
            HleSymbol::ByName { dll, export } => {
                self.register_export(arch, &dll, &export, convention, arg_count)
            }
            HleSymbol::ByOrdinal { dll, ordinal } => {
                self.register_ordinal(arch, &dll, ordinal, convention, arg_count)
            }
        }
    }

    pub fn lookup_export(&self, arch: HleArch, dll: &str, export: &str) -> Option<u64> {
        let key = (
            Self::arch_key(arch),
            normalize_dll_name(dll),
            export.to_string(),
        );
        self.by_name.get(&key).copied()
    }

    pub fn lookup_ordinal(&self, arch: HleArch, dll: &str, ordinal: u16) -> Option<u64> {
        let key = (Self::arch_key(arch), normalize_dll_name(dll), ordinal);
        self.by_ordinal.get(&key).copied()
    }

    pub fn lookup_thunk(&self, addr: u64) -> Option<&HleThunkEntry> {
        self.thunks_by_addr.get(&addr)
    }

    pub fn is_thunk_address(&self, addr: u64) -> bool {
        self.thunks_by_addr.contains_key(&addr)
    }

    pub fn register_pdata(&mut self, table: PdataTable) {
        self.pdata_modules.insert(table.image_base, table);
    }

    pub fn lookup_x64_unwind(&self, pc: u64) -> Option<(u64, RuntimeFunction)> {
        // Find the highest image_base <= pc.
        let (&base, table) = self.pdata_modules.range(..=pc).next_back()?;
        let rf = table.lookup(pc)?;
        Some((base, rf))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thunk_allocator_and_case_insensitive_dll_registry() {
        let mut hle = HleDispatcher::new();
        let a = hle
            .register_symbol(
                HleArch::X86,
                "KERNEL32.DLL!CreateFileA",
                CallingConvention::Stdcall,
                7,
            )
            .unwrap();
        assert_eq!(a, X86_THUNK_BASE);
        assert_eq!(
            hle.lookup_export(HleArch::X86, "kernel32.dll", "CreateFileA"),
            Some(a)
        );

        let b = hle
            .register_symbol(
                HleArch::X86,
                "WS2_32.DLL!#115",
                CallingConvention::Stdcall,
                2,
            )
            .unwrap();
        assert_eq!(b, X86_THUNK_BASE + X86_THUNK_STRIDE);
        assert_eq!(hle.lookup_ordinal(HleArch::X86, "ws2_32.dll", 115), Some(b));

        let c = hle
            .register_export(
                HleArch::X64,
                "NTDLL.DLL",
                "NtClose",
                CallingConvention::Win64,
                1,
            )
            .unwrap();
        assert_eq!(c, X64_THUNK_BASE);
        assert!(is_canonical_x64(c));
        assert_eq!(hle.lookup_thunk(c).unwrap().dll, "ntdll.dll");
    }

    #[test]
    fn x86_stdcall_cdecl_fastcall_abi_and_return() {
        let mut mem = VecMemory::new(0x1000, 0x200);
        // Stack at 0x1100: [ret=0x00401234, arg0=11, arg1=22, arg2=33]
        mem.write_u32(0x1100, 0x0040_1234).unwrap();
        mem.write_u32(0x1104, 11).unwrap();
        mem.write_u32(0x1108, 22).unwrap();
        mem.write_u32(0x110C, 33).unwrap();

        let mut regs = X86Regs {
            esp: 0x1100,
            ecx: 100,
            edx: 200,
            ..Default::default()
        };

        let std_args = read_x86_args(&regs, &mem, CallingConvention::Stdcall, 3).unwrap();
        assert_eq!(std_args, vec![11, 22, 33]);
        return_x86(&mut regs, &mem, CallingConvention::Stdcall, 42, 3).unwrap();
        assert_eq!(regs.eax, 42);
        assert_eq!(regs.eip, 0x0040_1234);
        assert_eq!(regs.esp, 0x1100 + 16);

        // cdecl leaves caller args on stack
        regs.esp = 0x1100;
        return_x86(&mut regs, &mem, CallingConvention::Cdecl, 7, 3).unwrap();
        assert_eq!(regs.esp, 0x1104);

        // fastcall uses ECX, EDX, then stack
        regs.esp = 0x1100;
        let fast_args = read_x86_args(&regs, &mem, CallingConvention::Fastcall, 3).unwrap();
        assert_eq!(fast_args, vec![100, 200, 11]);
        return_x86(&mut regs, &mem, CallingConvention::Fastcall, 9, 3).unwrap();
        assert_eq!(regs.esp, 0x1108);
    }

    #[test]
    fn x64_ms_abi_registers_and_shadow_space() {
        let mut mem = VecMemory::new(0x10_0000, 0x200);
        let rsp = 0x10_0080u64;
        mem.write_u64(rsp, 0x0000_0001_4000_1000).unwrap(); // return address
        // 32-byte shadow space at [rsp+8 .. rsp+40)
        mem.write_u64(rsp + 40, 50).unwrap(); // 5th arg
        mem.write_u64(rsp + 48, 60).unwrap(); // 6th arg

        let mut regs = X64Regs {
            rcx: 10,
            rdx: 20,
            r8: 30,
            r9: 40,
            rsp,
            ..Default::default()
        };

        let args = read_x64_args(&regs, &mem, 6).unwrap();
        assert_eq!(args, vec![10, 20, 30, 40, 50, 60]);
        let ret = return_x64(&mut regs, &mem, 0xDEAD_BEEF).unwrap();
        assert_eq!(ret, 0x0000_0001_4000_1000);
        assert_eq!(regs.rax, 0xDEAD_BEEF);
        assert_eq!(regs.rip, 0x0000_0001_4000_1000);
        assert_eq!(regs.rsp, rsp + 8);
    }

    #[test]
    fn x86_seh_chain_walk_and_unwind() {
        let mut mem = VecMemory::new(0x2000, 0x200);
        let fs_base = 0x2000u32;
        // FS:[0] -> frame1 (0x2040) -> frame2 (0x2080) -> SEH_CHAIN_END
        mem.write_u32(fs_base as u64, 0x2040).unwrap();
        mem.write_u32(0x2040, 0x2080).unwrap();
        mem.write_u32(0x2044, 0x0040_2000).unwrap();
        mem.write_u32(0x2080, SEH_CHAIN_END).unwrap();
        mem.write_u32(0x2084, 0x0040_3000).unwrap();

        let chain = walk_x86_seh_chain(fs_base, &mem, 16).unwrap();
        assert_eq!(chain.len(), 2);
        assert_eq!(chain[0].handler, 0x0040_2000);
        assert_eq!(chain[1].handler, 0x0040_3000);

        let unwound = unwind_x86_seh(fs_base, 0x2080, &mut mem, 16).unwrap();
        assert_eq!(unwound.len(), 1);
        assert_eq!(mem.read_u32(fs_base as u64).unwrap(), 0x2080);
    }

    #[test]
    fn x64_pdata_binary_search_and_unwind_info() {
        let image_base = 0x0000_0001_4000_0000u64;
        let mut pdata_bytes = Vec::new();
        for (begin, end, unw) in [
            (0x1000u32, 0x1080u32, 0x5000u32),
            (0x1080, 0x1200, 0x5020),
            (0x2000, 0x2100, 0x5040),
        ] {
            pdata_bytes.extend_from_slice(&begin.to_le_bytes());
            pdata_bytes.extend_from_slice(&end.to_le_bytes());
            pdata_bytes.extend_from_slice(&unw.to_le_bytes());
        }

        let mut hle = HleDispatcher::new();
        hle.register_pdata(PdataTable::parse(image_base, &pdata_bytes));

        let (base, rf) = hle.lookup_x64_unwind(image_base + 0x1100).unwrap();
        assert_eq!(base, image_base);
        assert_eq!(rf.begin_rva, 0x1080);
        assert_eq!(rf.end_rva, 0x1200);
        assert_eq!(rf.unwind_info_rva, 0x5020);
        assert_eq!(hle.lookup_x64_unwind(image_base + 0x1500), None);

        // Also test direct in-memory binary search
        let mut mem = VecMemory::new(image_base, 0x4000);
        mem.write_slice(image_base + 0x3000, &pdata_bytes).unwrap();
        let mem_rf = lookup_pdata_in_memory(
            image_base,
            0x3000,
            pdata_bytes.len() as u32,
            image_base + 0x2050,
            &mem,
        )
        .unwrap();
        assert_eq!(mem_rf.begin_rva, 0x2000);

        // Parse UNWIND_INFO with EHANDLER flag and 1 unwind code (padded to 2)
        let mut unw_bytes = vec![
            (UNW_FLAG_EHANDLER << 3) | 1, // version=1, flags=EHANDLER
            0x0C,                         // size_of_prolog
            1,                            // count_of_codes
            0x25,                         // frame_reg=5 (RBP), frame_off=2
            0x04,
            0x50, // code 0
            0x00,
            0x00, // padding code
        ];
        unw_bytes.extend_from_slice(&0x0000_9999u32.to_le_bytes());
        let info = parse_unwind_info(&unw_bytes).unwrap();
        assert_eq!(info.version, 1);
        assert_eq!(info.flags, UNW_FLAG_EHANDLER);
        assert_eq!(info.frame_register, 5);
        assert_eq!(info.frame_offset, 2);
        assert_eq!(info.exception_handler_rva, Some(0x9999));
    }
}
