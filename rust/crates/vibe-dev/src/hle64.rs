//! 64-bit live in-VM Windows 11 HLE trap bridge for vibe-dev.
//!
//! Mirrors `src/dos/guestKernelHle64.ts`:
//! - 4-level x86-64 PML4/PDPT/PD/PT page-table walker (4 KiB, 2 MiB, and 1 GiB pages).
//! - PE32+ (`0x020B`) export table resolver for 64-bit guest modules.
//! - Microsoft x64 ABI frame helper (`RCX`, `RDX`, `R8`, `R9`, `[RSP + 0x28..]`, `RAX`, stack pop).
//! - 2-byte prologue trap patching (`0x0F 0x0B` default) with original-byte restore and
//!   Windows 11 boot-accelerator handlers plus per-trap hit and saved-time telemetry.

use std::collections::{HashMap, VecDeque};

const CANONICAL_HIGH_MASK: u64 = 0xFFFF_8000_0000_0000;
const PTE_PRESENT: u64 = 0x1;
const PTE_WRITABLE: u64 = 0x2;
const PTE_USER: u64 = 0x4;
const PTE_PAGE_SIZE: u64 = 0x80;

const PHYS_MASK_4K: u64 = 0x000F_FFFF_FFFF_F000;
const PHYS_MASK_2M: u64 = 0x000F_FFFF_FFE0_0000;
const PHYS_MASK_1G: u64 = 0x000F_FFFF_C000_0000;

pub const IMAGE_DOS_SIGNATURE: u16 = 0x5A4D;
pub const IMAGE_NT_SIGNATURE: u32 = 0x0000_4550;
pub const IMAGE_NT_OPTIONAL_HDR64_MAGIC: u16 = 0x020B;
pub const IMAGE_SCN_MEM_EXECUTE: u32 = 0x2000_0000;
pub const IMAGE_SCN_MEM_DISCARDABLE: u32 = 0x0200_0000;

pub const STATUS_SUCCESS: u64 = 0;
pub const DEFAULT_QPC_FREQUENCY_HZ: u64 = 10_000_000;
pub const DEFAULT_QPC_STEP_TICKS: u64 = 100;

pub const TRAP_OPCODE_UD2: [u8; 2] = [0x0F, 0x0B];
pub const TRAP_OPCODE_INT3_NOP: [u8; 2] = [0xCC, 0x90];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PageSize64 {
    Size4K = 0x1000,
    Size2M = 0x20_0000,
    Size1G = 0x4000_0000,
}

impl PageSize64 {
    pub fn bytes(self) -> u64 {
        self as u64
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TranslateOptions64 {
    pub write: bool,
    pub user: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Translation64 {
    pub pa: u64,
    pub page_size: PageSize64,
    pub writable: bool,
    pub user: bool,
}

pub fn is_canonical_va64(va: u64) -> bool {
    let bit47 = (va >> 47) & 1;
    let high = va & CANONICAL_HIGH_MASK;
    if bit47 == 0 {
        high == 0
    } else {
        high == CANONICAL_HIGH_MASK
    }
}

pub trait GuestPhysMem64 {
    fn size(&self) -> usize;
    fn read_phys_bytes(&self, pa: u64, out: &mut [u8]) -> bool;
    fn write_phys_bytes(&mut self, pa: u64, data: &[u8]) -> bool;
    fn note_code_write(&mut self, _pa: u64, _len: usize) {}
}

pub struct FlatRam64 {
    pub ram: Vec<u8>,
    pub code_write_count: usize,
}

impl FlatRam64 {
    pub fn new(size: usize) -> Self {
        Self {
            ram: vec![0u8; size],
            code_write_count: 0,
        }
    }
}

impl GuestPhysMem64 for FlatRam64 {
    fn size(&self) -> usize {
        self.ram.len()
    }

    fn read_phys_bytes(&self, pa: u64, out: &mut [u8]) -> bool {
        let Ok(start) = usize::try_from(pa) else {
            return false;
        };
        let Some(end) = start.checked_add(out.len()) else {
            return false;
        };
        if end > self.ram.len() {
            return false;
        }
        out.copy_from_slice(&self.ram[start..end]);
        true
    }

    fn write_phys_bytes(&mut self, pa: u64, data: &[u8]) -> bool {
        let Ok(start) = usize::try_from(pa) else {
            return false;
        };
        let Some(end) = start.checked_add(data.len()) else {
            return false;
        };
        if end > self.ram.len() {
            return false;
        }
        self.ram[start..end].copy_from_slice(data);
        true
    }

    fn note_code_write(&mut self, _pa: u64, _len: usize) {
        self.code_write_count += 1;
    }
}

fn read_phys_u64<M: GuestPhysMem64 + ?Sized>(phys: &M, pa: u64) -> Option<u64> {
    let mut buf = [0u8; 8];
    if !phys.read_phys_bytes(pa, &mut buf) {
        return None;
    }
    Some(u64::from_le_bytes(buf))
}

pub fn translate_va64<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    va: u64,
    opts: TranslateOptions64,
) -> Option<Translation64> {
    if !is_canonical_va64(va) {
        return None;
    }

    let pml4_base = cr3 & PHYS_MASK_4K;
    let pml4_idx = (va >> 39) & 0x1FF;
    let pdpt_idx = (va >> 30) & 0x1FF;
    let pd_idx = (va >> 21) & 0x1FF;
    let pt_idx = (va >> 12) & 0x1FF;

    let pml4e = read_phys_u64(phys, pml4_base.checked_add(pml4_idx * 8)?)?;
    if (pml4e & PTE_PRESENT) == 0 {
        return None;
    }
    let mut writable = (pml4e & PTE_WRITABLE) != 0;
    let mut user = (pml4e & PTE_USER) != 0;

    let pdpt_base = pml4e & PHYS_MASK_4K;
    let pdpte = read_phys_u64(phys, pdpt_base.checked_add(pdpt_idx * 8)?)?;
    if (pdpte & PTE_PRESENT) == 0 {
        return None;
    }
    writable &= (pdpte & PTE_WRITABLE) != 0;
    user &= (pdpte & PTE_USER) != 0;

    if (pdpte & PTE_PAGE_SIZE) != 0 {
        if (opts.write && !writable) || (opts.user && !user) {
            return None;
        }
        let pa = (pdpte & PHYS_MASK_1G) | (va & 0x3FFF_FFFF);
        return Some(Translation64 {
            pa,
            page_size: PageSize64::Size1G,
            writable,
            user,
        });
    }

    let pd_base = pdpte & PHYS_MASK_4K;
    let pde = read_phys_u64(phys, pd_base.checked_add(pd_idx * 8)?)?;
    if (pde & PTE_PRESENT) == 0 {
        return None;
    }
    writable &= (pde & PTE_WRITABLE) != 0;
    user &= (pde & PTE_USER) != 0;

    if (pde & PTE_PAGE_SIZE) != 0 {
        if (opts.write && !writable) || (opts.user && !user) {
            return None;
        }
        let pa = (pde & PHYS_MASK_2M) | (va & 0x1F_FFFF);
        return Some(Translation64 {
            pa,
            page_size: PageSize64::Size2M,
            writable,
            user,
        });
    }

    let pt_base = pde & PHYS_MASK_4K;
    let pte = read_phys_u64(phys, pt_base.checked_add(pt_idx * 8)?)?;
    if (pte & PTE_PRESENT) == 0 {
        return None;
    }
    writable &= (pte & PTE_WRITABLE) != 0;
    user &= (pte & PTE_USER) != 0;
    if (opts.write && !writable) || (opts.user && !user) {
        return None;
    }
    let pa = (pte & PHYS_MASK_4K) | (va & 0xFFF);
    Some(Translation64 {
        pa,
        page_size: PageSize64::Size4K,
        writable,
        user,
    })
}

pub fn read_va_bytes<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    va: u64,
    len: usize,
    opts: TranslateOptions64,
) -> Option<Vec<u8>> {
    if len == 0 {
        return Some(Vec::new());
    }
    let mut out = vec![0u8; len];
    let mut offset = 0usize;
    let mut cur_va = va;

    while offset < len {
        let xlat = translate_va64(phys, cr3, cur_va, opts)?;
        let page_bytes = xlat.page_size.bytes();
        let in_page = (cur_va & (page_bytes - 1)) as usize;
        let chunk = (len - offset).min((page_bytes as usize) - in_page);
        if !phys.read_phys_bytes(xlat.pa, &mut out[offset..offset + chunk]) {
            return None;
        }
        offset += chunk;
        cur_va = cur_va.wrapping_add(chunk as u64);
    }
    Some(out)
}

/// Probes every destination page before writing so a missing page leaves guest RAM untouched.
pub fn write_va_bytes<M: GuestPhysMem64 + ?Sized>(
    phys: &mut M,
    cr3: u64,
    va: u64,
    data: &[u8],
    opts: TranslateOptions64,
) -> bool {
    if data.is_empty() {
        return true;
    }
    let mut spans: Vec<(u64, usize, usize)> = Vec::new();
    let mut offset = 0usize;
    let mut cur_va = va;
    let ram_size = phys.size() as u64;

    while offset < data.len() {
        let Some(xlat) = translate_va64(phys, cr3, cur_va, opts) else {
            return false;
        };
        let page_bytes = xlat.page_size.bytes();
        let in_page = (cur_va & (page_bytes - 1)) as usize;
        let chunk = (data.len() - offset).min((page_bytes as usize) - in_page);
        let Some(end_pa) = xlat.pa.checked_add(chunk as u64) else {
            return false;
        };
        if end_pa > ram_size {
            return false;
        }
        spans.push((xlat.pa, offset, chunk));
        offset += chunk;
        cur_va = cur_va.wrapping_add(chunk as u64);
    }

    for (pa, start, len) in spans {
        if !phys.write_phys_bytes(pa, &data[start..start + len]) {
            return false;
        }
    }
    true
}

pub fn read_va_u16<M: GuestPhysMem64 + ?Sized>(phys: &M, cr3: u64, va: u64) -> Option<u16> {
    let b = read_va_bytes(phys, cr3, va, 2, TranslateOptions64::default())?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

pub fn read_va_u32<M: GuestPhysMem64 + ?Sized>(phys: &M, cr3: u64, va: u64) -> Option<u32> {
    let b = read_va_bytes(phys, cr3, va, 4, TranslateOptions64::default())?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

pub fn read_va_u64<M: GuestPhysMem64 + ?Sized>(phys: &M, cr3: u64, va: u64) -> Option<u64> {
    let b = read_va_bytes(phys, cr3, va, 8, TranslateOptions64::default())?;
    Some(u64::from_le_bytes([
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
    ]))
}

pub fn read_va_i64<M: GuestPhysMem64 + ?Sized>(phys: &M, cr3: u64, va: u64) -> Option<i64> {
    read_va_u64(phys, cr3, va).map(|v| v as i64)
}

pub fn write_va_u64<M: GuestPhysMem64 + ?Sized>(
    phys: &mut M,
    cr3: u64,
    va: u64,
    value: u64,
    opts: TranslateOptions64,
) -> bool {
    write_va_bytes(phys, cr3, va, &value.to_le_bytes(), opts)
}

pub fn read_va_cstring<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    va: u64,
    max_len: usize,
) -> Option<String> {
    if va == 0 {
        return None;
    }
    let mut bytes = Vec::new();
    for i in 0..max_len {
        let Some(b) = read_va_bytes(
            phys,
            cr3,
            va.wrapping_add(i as u64),
            1,
            TranslateOptions64::default(),
        ) else {
            if bytes.is_empty() {
                return None;
            }
            break;
        };
        if b[0] == 0 {
            break;
        }
        bytes.push(b[0]);
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pe64Section {
    pub name: String,
    pub virtual_size: u32,
    pub virtual_address: u32,
    pub raw_size: u32,
    pub raw_address: u32,
    pub characteristics: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pe64Header {
    pub image_base: u64,
    pub size_of_image: u32,
    pub export_dir_rva: u32,
    pub export_dir_size: u32,
    pub sections: Vec<Pe64Section>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pe64Export {
    pub name: String,
    pub ordinal: u32,
    pub rva: u32,
    pub va: u64,
    pub forwarded: bool,
    pub forwarder: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Pe64ExportTable {
    pub module_name: String,
    pub image_base: u64,
    pub exports: Vec<Pe64Export>,
    pub exports_by_name: HashMap<String, usize>,
}

impl Pe64ExportTable {
    pub fn get(&self, name: &str) -> Option<&Pe64Export> {
        self.exports_by_name.get(name).map(|&idx| &self.exports[idx])
    }
}

pub fn parse_pe64_header<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    image_base: u64,
) -> Option<Pe64Header> {
    if read_va_u16(phys, cr3, image_base)? != IMAGE_DOS_SIGNATURE {
        return None;
    }
    let e_lfanew = read_va_u32(phys, cr3, image_base.wrapping_add(0x3C))?;
    if !(0x40..=0x4000).contains(&e_lfanew) {
        return None;
    }

    let nt_base = image_base.wrapping_add(e_lfanew as u64);
    if read_va_u32(phys, cr3, nt_base)? != IMAGE_NT_SIGNATURE {
        return None;
    }
    let num_sections = read_va_u16(phys, cr3, nt_base.wrapping_add(6))?;
    let opt_size = read_va_u16(phys, cr3, nt_base.wrapping_add(20))?;
    if opt_size < 0x78 {
        return None;
    }

    let opt_base = nt_base.wrapping_add(24);
    if read_va_u16(phys, cr3, opt_base)? != IMAGE_NT_OPTIONAL_HDR64_MAGIC {
        return None;
    }
    let size_of_image = read_va_u32(phys, cr3, opt_base.wrapping_add(56))?;
    let num_rva_and_sizes = read_va_u32(phys, cr3, opt_base.wrapping_add(108))?;

    let (export_dir_rva, export_dir_size) = if num_rva_and_sizes >= 1 {
        (
            read_va_u32(phys, cr3, opt_base.wrapping_add(112))?,
            read_va_u32(phys, cr3, opt_base.wrapping_add(116))?,
        )
    } else {
        (0, 0)
    };

    let mut sections = Vec::new();
    let sec_base = opt_base.wrapping_add(opt_size as u64);
    let clamped = (num_sections as usize).min(96);
    for i in 0..clamped {
        let Some(raw) = read_va_bytes(
            phys,
            cr3,
            sec_base.wrapping_add((i * 40) as u64),
            40,
            TranslateOptions64::default(),
        ) else {
            break;
        };
        let name_end = raw[0..8].iter().position(|&b| b == 0).unwrap_or(8);
        let name = String::from_utf8_lossy(&raw[0..name_end]).into_owned();
        sections.push(Pe64Section {
            name,
            virtual_size: u32::from_le_bytes([raw[8], raw[9], raw[10], raw[11]]),
            virtual_address: u32::from_le_bytes([raw[12], raw[13], raw[14], raw[15]]),
            raw_size: u32::from_le_bytes([raw[16], raw[17], raw[18], raw[19]]),
            raw_address: u32::from_le_bytes([raw[20], raw[21], raw[22], raw[23]]),
            characteristics: u32::from_le_bytes([raw[36], raw[37], raw[38], raw[39]]),
        });
    }

    Some(Pe64Header {
        image_base,
        size_of_image,
        export_dir_rva,
        export_dir_size,
        sections,
    })
}

pub fn is_executable_section_rva(header: &Pe64Header, rva: u32) -> bool {
    if header.sections.is_empty() {
        return true;
    }
    for sec in &header.sections {
        let span = sec.virtual_size.max(sec.raw_size);
        let end = sec.virtual_address.saturating_add(span);
        if rva >= sec.virtual_address && rva < end {
            let exec = (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) != 0;
            let discardable = (sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) != 0;
            return exec && !discardable;
        }
    }
    false
}

pub fn resolve_pe64_exports<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    image_base: u64,
) -> Option<Pe64ExportTable> {
    let header = parse_pe64_header(phys, cr3, image_base)?;
    if header.export_dir_rva == 0 || header.export_dir_size == 0 {
        return None;
    }
    let exp_va = image_base.wrapping_add(header.export_dir_rva as u64);
    let dir = read_va_bytes(phys, cr3, exp_va, 40, TranslateOptions64::default())?;

    let name_rva = u32::from_le_bytes([dir[12], dir[13], dir[14], dir[15]]);
    let ordinal_base = u32::from_le_bytes([dir[16], dir[17], dir[18], dir[19]]);
    let num_functions = u32::from_le_bytes([dir[20], dir[21], dir[22], dir[23]]);
    let num_names = u32::from_le_bytes([dir[24], dir[25], dir[26], dir[27]]);
    let addr_functions = u32::from_le_bytes([dir[28], dir[29], dir[30], dir[31]]);
    let addr_names = u32::from_le_bytes([dir[32], dir[33], dir[34], dir[35]]);
    let addr_ordinals = u32::from_le_bytes([dir[36], dir[37], dir[38], dir[39]]);

    if num_names > 65_536 || num_functions > 65_536 {
        return None;
    }

    let module_name = if name_rva != 0 {
        read_va_cstring(phys, cr3, image_base.wrapping_add(name_rva as u64), 128)
            .unwrap_or_default()
    } else {
        String::new()
    };

    let exp_start = header.export_dir_rva;
    let exp_end = header.export_dir_rva.saturating_add(header.export_dir_size);
    let funcs_base = image_base.wrapping_add(addr_functions as u64);
    let names_base = image_base.wrapping_add(addr_names as u64);
    let ords_base = image_base.wrapping_add(addr_ordinals as u64);

    let mut exports = Vec::new();
    let mut exports_by_name = HashMap::new();

    for i in 0..num_names {
        let Some(fn_name_rva) = read_va_u32(phys, cr3, names_base.wrapping_add((i as u64) * 4))
        else {
            continue;
        };
        let Some(ord_idx) = read_va_u16(phys, cr3, ords_base.wrapping_add((i as u64) * 2)) else {
            continue;
        };
        if (ord_idx as u32) >= num_functions {
            continue;
        }
        let Some(fn_name) =
            read_va_cstring(phys, cr3, image_base.wrapping_add(fn_name_rva as u64), 256)
        else {
            continue;
        };
        if fn_name.is_empty() {
            continue;
        }
        let Some(fn_rva) = read_va_u32(phys, cr3, funcs_base.wrapping_add((ord_idx as u64) * 4))
        else {
            continue;
        };
        if fn_rva == 0 {
            continue;
        }

        let forwarded = fn_rva >= exp_start && fn_rva < exp_end;
        let forwarder = if forwarded {
            read_va_cstring(phys, cr3, image_base.wrapping_add(fn_rva as u64), 256)
        } else {
            None
        };
        let idx = exports.len();
        exports_by_name.insert(fn_name.clone(), idx);
        exports.push(Pe64Export {
            name: fn_name,
            ordinal: ordinal_base.wrapping_add(ord_idx as u32),
            rva: fn_rva,
            va: image_base.wrapping_add(fn_rva as u64),
            forwarded,
            forwarder,
        });
    }

    Some(Pe64ExportTable {
        module_name,
        image_base,
        exports,
        exports_by_name,
    })
}

pub fn resolve_pe64_export<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    image_base: u64,
    export_name: &str,
) -> Option<Pe64Export> {
    let table = resolve_pe64_exports(phys, cr3, image_base)?;
    table.get(export_name).cloned()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reg64 {
    Rax = 0,
    Rcx = 1,
    Rdx = 2,
    Rbx = 3,
    Rsp = 4,
    Rbp = 5,
    Rsi = 6,
    Rdi = 7,
    R8 = 8,
    R9 = 9,
    R10 = 10,
    R11 = 11,
    R12 = 12,
    R13 = 13,
    R14 = 14,
    R15 = 15,
}

pub trait Hle64Cpu {
    fn get_reg(&self, reg: Reg64) -> u64;
    fn set_reg(&mut self, reg: Reg64, value: u64);
    fn get_rip(&self) -> u64;
    fn set_rip(&mut self, value: u64);
    fn get_cr3(&self) -> u64;
    fn get_cpl(&self) -> u8;
}

#[derive(Clone, Debug, Default)]
pub struct MockCpu64 {
    pub regs: [u64; 16],
    pub rip: u64,
    pub cr3: u64,
    pub cpl: u8,
}

impl Hle64Cpu for MockCpu64 {
    fn get_reg(&self, reg: Reg64) -> u64 {
        self.regs[reg as usize]
    }

    fn set_reg(&mut self, reg: Reg64, value: u64) {
        self.regs[reg as usize] = value;
    }

    fn get_rip(&self) -> u64 {
        self.rip
    }

    fn set_rip(&mut self, value: u64) {
        self.rip = value;
    }

    fn get_cr3(&self) -> u64 {
        self.cr3
    }

    fn get_cpl(&self) -> u8 {
        self.cpl
    }
}

impl Hle64Cpu for vibe_cpu::Cpu {
    fn get_reg(&self, reg: Reg64) -> u64 {
        self.gpr[reg as usize]
    }

    fn set_reg(&mut self, reg: Reg64, value: u64) {
        self.gpr[reg as usize] = value;
    }

    fn get_rip(&self) -> u64 {
        self.rip
    }

    fn set_rip(&mut self, value: u64) {
        self.rip = value;
    }

    fn get_cr3(&self) -> u64 {
        self.sys.cr3
    }

    fn get_cpl(&self) -> u8 {
        self.sys.cpl
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hle64Action {
    Return(u64),
    ReturnVoid,
    Decline,
    Retry,
}

pub struct Hle64Context<'a, C: Hle64Cpu + ?Sized, M: GuestPhysMem64 + ?Sized> {
    pub cpu: &'a mut C,
    pub phys: &'a mut M,
    pub cr3: u64,
    saved_us_this_call: u64,
}

impl<'a, C: Hle64Cpu + ?Sized, M: GuestPhysMem64 + ?Sized> Hle64Context<'a, C, M> {
    pub fn new(cpu: &'a mut C, phys: &'a mut M) -> Self {
        let cr3 = cpu.get_cr3();
        Self {
            cpu,
            phys,
            cr3,
            saved_us_this_call: 0,
        }
    }

    /// Reads an integer/pointer argument under the Microsoft x64 calling convention:
    /// RCX, RDX, R8, R9, then `[RSP + 0x28 + (index - 4) * 8]`.
    pub fn read_arg(&self, index: usize) -> Option<u64> {
        match index {
            0 => Some(self.cpu.get_reg(Reg64::Rcx)),
            1 => Some(self.cpu.get_reg(Reg64::Rdx)),
            2 => Some(self.cpu.get_reg(Reg64::R8)),
            3 => Some(self.cpu.get_reg(Reg64::R9)),
            n => {
                let rsp = self.cpu.get_reg(Reg64::Rsp);
                let addr = rsp.wrapping_add(0x28 + ((n - 4) as u64) * 8);
                read_va_u64(self.phys, self.cr3, addr)
            }
        }
    }

    pub fn read_arg_u32(&self, index: usize) -> Option<u32> {
        self.read_arg(index).map(|v| v as u32)
    }

    pub fn read_cstring(&self, va: u64, max_len: usize) -> Option<String> {
        read_va_cstring(self.phys, self.cr3, va, max_len)
    }

    pub fn read_i64(&self, va: u64) -> Option<i64> {
        read_va_i64(self.phys, self.cr3, va)
    }

    pub fn write_u64(&mut self, va: u64, value: u64) -> bool {
        write_va_u64(
            self.phys,
            self.cr3,
            va,
            value,
            TranslateOptions64 {
                write: true,
                user: false,
            },
        )
    }

    pub fn record_saved_us(&mut self, us: u64) {
        self.saved_us_this_call = self.saved_us_this_call.saturating_add(us);
    }

    pub fn take_saved_us(&mut self) -> u64 {
        let v = self.saved_us_this_call;
        self.saved_us_this_call = 0;
        v
    }

    /// Pops return RIP from `[RSP]`, advances `RSP += 8`, and sets `RAX` when provided.
    pub fn return_to_caller(&mut self, return_value: Option<u64>) -> bool {
        let rsp = self.cpu.get_reg(Reg64::Rsp);
        let Some(ret_rip) = read_va_u64(self.phys, self.cr3, rsp) else {
            return false;
        };
        if let Some(val) = return_value {
            self.cpu.set_reg(Reg64::Rax, val);
        }
        self.cpu.set_rip(ret_rip);
        self.cpu.set_reg(Reg64::Rsp, rsp.wrapping_add(8));
        true
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Win11TrapKind {
    KeStallExecutionProcessor,
    KeQueryPerformanceCounter,
    CiValidateImageHeader,
    CiCheckSignedFile,
    NewdevSilentTrue,
    DbgPrintEx,
    KdRefreshDebuggerNotPresent,
    Sleep,
    NtDelayExecution,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Hle64TrapStats {
    pub hits: u64,
    pub declines: u64,
    pub retries: u64,
    pub saved_us: u64,
}

#[derive(Clone, Debug)]
pub struct Hle64TrapEntry {
    pub key: String,
    pub module_name: String,
    pub export_name: String,
    pub va: u64,
    pub pa: u64,
    pub cr3: u64,
    pub original_bytes: Vec<u8>,
    pub trap_bytes: Vec<u8>,
    pub user_mode: bool,
    pub kind: Win11TrapKind,
    pub stats: Hle64TrapStats,
    pub active: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DebugPrintRecord64 {
    pub component_id: u32,
    pub level: u32,
    pub format: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Hle64Telemetry {
    pub total_hits: u64,
    pub total_declines: u64,
    pub total_retries: u64,
    pub total_saved_us: u64,
    pub per_trap: HashMap<String, Hle64TrapStats>,
}

fn normalize_module_name(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

pub fn trap_key(module_name: &str, export_name: &str) -> String {
    format!("{}!{}", normalize_module_name(module_name), export_name)
}

pub type Hle64Bridge = Hle64TrapTable;

pub struct Hle64TrapTable {
    pub trap_opcode: Vec<u8>,
    pub qpc_frequency_hz: u64,
    pub qpc_step_ticks: u64,
    pub max_boot_sleep_ms: u64,
    pub max_debug_log_entries: usize,
    qpc_counter: u64,
    active_trap_count: usize,
    specs: HashMap<String, (Win11TrapKind, bool)>,
    traps_by_va: HashMap<u64, Hle64TrapEntry>,
    debug_log: VecDeque<DebugPrintRecord64>,
}

impl Default for Hle64TrapTable {
    fn default() -> Self {
        Self::new()
    }
}

impl Hle64TrapTable {
    pub fn new() -> Self {
        let mut table = Self {
            trap_opcode: TRAP_OPCODE_UD2.to_vec(),
            qpc_frequency_hz: DEFAULT_QPC_FREQUENCY_HZ,
            qpc_step_ticks: DEFAULT_QPC_STEP_TICKS,
            max_boot_sleep_ms: 5000,
            max_debug_log_entries: 256,
            qpc_counter: 1000,
            active_trap_count: 0,
            specs: HashMap::new(),
            traps_by_va: HashMap::new(),
            debug_log: VecDeque::new(),
        };
        table.register_default_win11_traps();
        table
    }

    pub fn with_opcode(mut self, opcode: &[u8]) -> Self {
        if !opcode.is_empty() {
            self.trap_opcode = opcode.to_vec();
        }
        self
    }

    pub fn register_spec(&mut self, module_name: &str, export_name: &str, kind: Win11TrapKind, user_mode: bool) {
        self.specs
            .insert(trap_key(module_name, export_name), (kind, user_mode));
    }

    pub fn register_default_win11_traps(&mut self) {
        self.register_spec(
            "ntoskrnl.exe",
            "KeStallExecutionProcessor",
            Win11TrapKind::KeStallExecutionProcessor,
            false,
        );
        self.register_spec(
            "hal.dll",
            "KeStallExecutionProcessor",
            Win11TrapKind::KeStallExecutionProcessor,
            false,
        );
        self.register_spec(
            "ntoskrnl.exe",
            "KeQueryPerformanceCounter",
            Win11TrapKind::KeQueryPerformanceCounter,
            false,
        );
        self.register_spec(
            "ci.dll",
            "CiValidateImageHeader",
            Win11TrapKind::CiValidateImageHeader,
            false,
        );
        self.register_spec(
            "ci.dll",
            "CiCheckSignedFile",
            Win11TrapKind::CiCheckSignedFile,
            false,
        );
        self.register_spec(
            "newdev.dll",
            "ClientSideInstall",
            Win11TrapKind::NewdevSilentTrue,
            true,
        );
        self.register_spec(
            "newdev.dll",
            "InstallNewDevice",
            Win11TrapKind::NewdevSilentTrue,
            true,
        );
        self.register_spec(
            "newdev.dll",
            "DiInstallDevice",
            Win11TrapKind::NewdevSilentTrue,
            true,
        );
        self.register_spec(
            "ntoskrnl.exe",
            "DbgPrintEx",
            Win11TrapKind::DbgPrintEx,
            false,
        );
        self.register_spec(
            "ntoskrnl.exe",
            "KdRefreshDebuggerNotPresent",
            Win11TrapKind::KdRefreshDebuggerNotPresent,
            false,
        );
        self.register_spec("kernelbase.dll", "Sleep", Win11TrapKind::Sleep, true);
        self.register_spec("kernel32.dll", "Sleep", Win11TrapKind::Sleep, true);
        self.register_spec(
            "ntdll.dll",
            "NtDelayExecution",
            Win11TrapKind::NtDelayExecution,
            true,
        );
    }

    #[inline]
    pub fn is_active(&self) -> bool {
        self.active_trap_count > 0
    }

    pub fn clear_without_restore(&mut self) {
        self.traps_by_va.clear();
        self.active_trap_count = 0;
        self.debug_log.clear();
    }

    pub fn debug_log(&self) -> &VecDeque<DebugPrintRecord64> {
        &self.debug_log
    }

    pub fn install_trap_at_va<M: GuestPhysMem64 + ?Sized>(
        &mut self,
        phys: &mut M,
        va: u64,
        cr3: u64,
        module_name: &str,
        export_name: &str,
        kind: Win11TrapKind,
        user_mode: bool,
    ) -> bool {
        if self.traps_by_va.contains_key(&va) || self.trap_opcode.is_empty() {
            return false;
        }
        let trap_len = self.trap_opcode.len();
        let Some(start_xlat) = translate_va64(phys, cr3, va, TranslateOptions64::default()) else {
            return false;
        };
        let Some(end_xlat) = translate_va64(
            phys,
            cr3,
            va.wrapping_add((trap_len - 1) as u64),
            TranslateOptions64::default(),
        ) else {
            return false;
        };
        if end_xlat.pa != start_xlat.pa.wrapping_add((trap_len - 1) as u64) {
            return false;
        }

        let mut original = vec![0u8; trap_len];
        if !phys.read_phys_bytes(start_xlat.pa, &mut original) {
            return false;
        }
        if !phys.write_phys_bytes(start_xlat.pa, &self.trap_opcode) {
            return false;
        }
        phys.note_code_write(start_xlat.pa, trap_len);

        let norm_mod = normalize_module_name(module_name);
        let key = trap_key(&norm_mod, export_name);
        self.traps_by_va.insert(
            va,
            Hle64TrapEntry {
                key,
                module_name: norm_mod,
                export_name: export_name.to_string(),
                va,
                pa: start_xlat.pa,
                cr3: cr3 & PHYS_MASK_4K,
                original_bytes: original,
                trap_bytes: self.trap_opcode.clone(),
                user_mode,
                kind,
                stats: Hle64TrapStats::default(),
                active: true,
            },
        );
        self.active_trap_count += 1;
        true
    }

    pub fn install_module_traps<M: GuestPhysMem64 + ?Sized>(
        &mut self,
        phys: &mut M,
        module_name: &str,
        image_base: u64,
        cr3: u64,
    ) -> usize {
        let Some(header) = parse_pe64_header(phys, cr3, image_base) else {
            return 0;
        };
        let Some(table) = resolve_pe64_exports(phys, cr3, image_base) else {
            return 0;
        };
        let effective_name = if module_name.is_empty() {
            table.module_name.as_str()
        } else {
            module_name
        };

        let mut installed = 0usize;
        for exp in &table.exports {
            if exp.forwarded || !is_executable_section_rva(&header, exp.rva) {
                continue;
            }
            let key = trap_key(effective_name, &exp.name);
            let Some(&(kind, user_mode)) = self.specs.get(&key) else {
                continue;
            };
            if self.install_trap_at_va(
                phys,
                exp.va,
                cr3,
                effective_name,
                &exp.name,
                kind,
                user_mode,
            ) {
                installed += 1;
            }
        }
        installed
    }

    pub fn uninstall_trap<M: GuestPhysMem64 + ?Sized>(&mut self, phys: &mut M, va: u64) -> bool {
        let Some(mut entry) = self.traps_by_va.remove(&va) else {
            return false;
        };
        if entry.active {
            phys.write_phys_bytes(entry.pa, &entry.original_bytes);
            phys.note_code_write(entry.pa, entry.original_bytes.len());
            entry.active = false;
            self.active_trap_count = self.active_trap_count.saturating_sub(1);
        }
        true
    }

    pub fn detach_all<M: GuestPhysMem64 + ?Sized>(&mut self, phys: &mut M) -> usize {
        let vas: Vec<u64> = self.traps_by_va.keys().copied().collect();
        let mut count = 0usize;
        for va in vas {
            if self.uninstall_trap(phys, va) {
                count += 1;
            }
        }
        count
    }

    fn find_trap_va(&self, rip: u64) -> Option<u64> {
        if let Some(t) = self.traps_by_va.get(&rip)
            && t.active
        {
            return Some(rip);
        }
        let prev = rip.wrapping_sub(self.trap_opcode.len() as u64);
        if let Some(t) = self.traps_by_va.get(&prev)
            && t.active
            && rip == t.va.wrapping_add(t.trap_bytes.len() as u64)
        {
            return Some(prev);
        }
        let prev_int3 = rip.wrapping_sub(1);
        if let Some(t) = self.traps_by_va.get(&prev_int3)
            && t.active
            && t.trap_bytes.first() == Some(&0xCC)
        {
            return Some(prev_int3);
        }
        None
    }

    fn run_builtin<C: Hle64Cpu + ?Sized, M: GuestPhysMem64 + ?Sized>(
        &mut self,
        kind: Win11TrapKind,
        ctx: &mut Hle64Context<'_, C, M>,
    ) -> Hle64Action {
        match kind {
            Win11TrapKind::KeStallExecutionProcessor => {
                let us = ctx.read_arg_u32(0).unwrap_or(0) as u64;
                ctx.record_saved_us(us);
                Hle64Action::Return(0)
            }
            Win11TrapKind::KeQueryPerformanceCounter => {
                if let Some(freq_ptr) = ctx.read_arg(0)
                    && freq_ptr != 0
                    && !ctx.write_u64(freq_ptr, self.qpc_frequency_hz)
                {
                    return Hle64Action::Decline;
                }
                self.qpc_counter = self.qpc_counter.wrapping_add(self.qpc_step_ticks);
                Hle64Action::Return(self.qpc_counter)
            }
            Win11TrapKind::CiValidateImageHeader | Win11TrapKind::CiCheckSignedFile => {
                ctx.record_saved_us(250);
                Hle64Action::Return(STATUS_SUCCESS)
            }
            Win11TrapKind::NewdevSilentTrue => {
                ctx.record_saved_us(50_000);
                Hle64Action::Return(1)
            }
            Win11TrapKind::DbgPrintEx => {
                let component_id = ctx.read_arg_u32(0).unwrap_or(0);
                let level = ctx.read_arg_u32(1).unwrap_or(0);
                let fmt_ptr = ctx.read_arg(2).unwrap_or(0);
                let format = if fmt_ptr != 0 {
                    ctx.read_cstring(fmt_ptr, 256).unwrap_or_default()
                } else {
                    String::new()
                };
                if self.debug_log.len() >= self.max_debug_log_entries {
                    self.debug_log.pop_front();
                }
                self.debug_log.push_back(DebugPrintRecord64 {
                    component_id,
                    level,
                    format,
                });
                ctx.record_saved_us(5);
                Hle64Action::Return(STATUS_SUCCESS)
            }
            Win11TrapKind::KdRefreshDebuggerNotPresent => {
                ctx.record_saved_us(10);
                Hle64Action::Return(1)
            }
            Win11TrapKind::Sleep => {
                let ms = ctx.read_arg_u32(0).unwrap_or(0) as u64;
                let bounded = ms.min(self.max_boot_sleep_ms);
                ctx.record_saved_us(bounded.saturating_mul(1000));
                Hle64Action::Return(0)
            }
            Win11TrapKind::NtDelayExecution => {
                let Some(interval_ptr) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if interval_ptr == 0 {
                    return Hle64Action::Decline;
                }
                let Some(interval) = ctx.read_i64(interval_ptr) else {
                    return Hle64Action::Decline;
                };
                if interval < 0 {
                    let us = (interval.unsigned_abs()) / 10;
                    let capped = us.min(self.max_boot_sleep_ms.saturating_mul(1000));
                    ctx.record_saved_us(capped);
                }
                Hle64Action::Return(STATUS_SUCCESS)
            }
        }
    }

    pub fn handle_trap<C: Hle64Cpu + ?Sized, M: GuestPhysMem64 + ?Sized>(
        &mut self,
        cpu: &mut C,
        phys: &mut M,
    ) -> bool {
        let Some(trap_va) = self.find_trap_va(cpu.get_rip()) else {
            return false;
        };
        let (kind, user_mode) = {
            let entry = &self.traps_by_va[&trap_va];
            (entry.kind, entry.user_mode)
        };
        if !user_mode && cpu.get_cpl() != 0 {
            if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                entry.stats.declines += 1;
            }
            return false;
        }

        let mut ctx = Hle64Context::new(cpu, phys);
        let action = self.run_builtin(kind, &mut ctx);
        let saved_us = ctx.take_saved_us();

        match action {
            Hle64Action::Return(val) => {
                if !ctx.return_to_caller(Some(val)) {
                    if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                        entry.stats.declines += 1;
                    }
                    return false;
                }
                if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                    entry.stats.hits += 1;
                    entry.stats.saved_us = entry.stats.saved_us.saturating_add(saved_us);
                }
                true
            }
            Hle64Action::ReturnVoid => {
                if !ctx.return_to_caller(None) {
                    if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                        entry.stats.declines += 1;
                    }
                    return false;
                }
                if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                    entry.stats.hits += 1;
                    entry.stats.saved_us = entry.stats.saved_us.saturating_add(saved_us);
                }
                true
            }
            Hle64Action::Retry => {
                ctx.cpu.set_rip(trap_va);
                if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                    entry.stats.retries += 1;
                }
                true
            }
            Hle64Action::Decline => {
                if let Some(entry) = self.traps_by_va.get_mut(&trap_va) {
                    entry.stats.declines += 1;
                }
                false
            }
        }
    }

    pub fn telemetry(&self) -> Hle64Telemetry {
        let mut out = Hle64Telemetry::default();
        for entry in self.traps_by_va.values() {
            out.total_hits += entry.stats.hits;
            out.total_declines += entry.stats.declines;
            out.total_retries += entry.stats.retries;
            out.total_saved_us += entry.stats.saved_us;
            out.per_trap.insert(entry.key.clone(), entry.stats.clone());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct PtBuilder {
        cr3: u64,
        next_table_pa: u64,
    }

    impl PtBuilder {
        fn new(cr3: u64) -> Self {
            Self {
                cr3,
                next_table_pa: cr3 + 0x1000,
            }
        }

        fn ensure_entry(&mut self, ram: &mut FlatRam64, table_pa: u64, idx: u64, flags: u64) -> u64 {
            let entry_pa = table_pa + idx * 8;
            let existing = read_phys_u64(ram, entry_pa).unwrap_or(0);
            if (existing & PTE_PRESENT) != 0 {
                return existing & PHYS_MASK_4K;
            }
            let child = self.next_table_pa;
            self.next_table_pa += 0x1000;
            assert!(ram.write_phys_bytes(entry_pa, &(child | flags).to_le_bytes()));
            child
        }

        fn map_4k(&mut self, ram: &mut FlatRam64, va: u64, pa: u64, flags: u64) {
            let pdpt = self.ensure_entry(ram, self.cr3, (va >> 39) & 0x1FF, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
            let pd = self.ensure_entry(ram, pdpt, (va >> 30) & 0x1FF, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
            let pt = self.ensure_entry(ram, pd, (va >> 21) & 0x1FF, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
            let entry_pa = pt + ((va >> 12) & 0x1FF) * 8;
            assert!(ram.write_phys_bytes(entry_pa, &((pa & PHYS_MASK_4K) | flags).to_le_bytes()));
        }

        fn map_2m(&mut self, ram: &mut FlatRam64, va: u64, pa: u64, flags: u64) {
            let pdpt = self.ensure_entry(ram, self.cr3, (va >> 39) & 0x1FF, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
            let pd = self.ensure_entry(ram, pdpt, (va >> 30) & 0x1FF, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
            let entry_pa = pd + ((va >> 21) & 0x1FF) * 8;
            assert!(ram.write_phys_bytes(entry_pa, &((pa & PHYS_MASK_2M) | flags | PTE_PAGE_SIZE).to_le_bytes()));
        }

        fn map_1g(&mut self, ram: &mut FlatRam64, va: u64, pa: u64, flags: u64) {
            let pdpt = self.ensure_entry(ram, self.cr3, (va >> 39) & 0x1FF, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
            let entry_pa = pdpt + ((va >> 30) & 0x1FF) * 8;
            assert!(ram.write_phys_bytes(entry_pa, &((pa & PHYS_MASK_1G) | flags | PTE_PAGE_SIZE).to_le_bytes()));
        }
    }

    fn write_synthetic_pe64(
        ram: &mut FlatRam64,
        cr3: u64,
        image_base: u64,
        module_name: &str,
        exports: &[(&str, u32, Option<&str>)],
    ) {
        let mut img = vec![0u8; 0x4000];
        img[0..2].copy_from_slice(&IMAGE_DOS_SIGNATURE.to_le_bytes());
        let e_lfanew = 0x80usize;
        img[0x3C..0x40].copy_from_slice(&(e_lfanew as u32).to_le_bytes());

        img[e_lfanew..e_lfanew + 4].copy_from_slice(&IMAGE_NT_SIGNATURE.to_le_bytes());
        img[e_lfanew + 4..e_lfanew + 6].copy_from_slice(&0x8664u16.to_le_bytes());
        img[e_lfanew + 6..e_lfanew + 8].copy_from_slice(&2u16.to_le_bytes());
        let opt_size = 0xF0usize;
        img[e_lfanew + 20..e_lfanew + 22].copy_from_slice(&(opt_size as u16).to_le_bytes());

        let opt = e_lfanew + 24;
        img[opt..opt + 2].copy_from_slice(&IMAGE_NT_OPTIONAL_HDR64_MAGIC.to_le_bytes());
        img[opt + 56..opt + 60].copy_from_slice(&0x4000u32.to_le_bytes());
        img[opt + 108..opt + 112].copy_from_slice(&16u32.to_le_bytes());
        img[opt + 112..opt + 116].copy_from_slice(&0x2000u32.to_le_bytes());
        img[opt + 116..opt + 120].copy_from_slice(&0x1000u32.to_le_bytes());

        // .text section
        let sec0 = opt + opt_size;
        img[sec0..sec0 + 5].copy_from_slice(b".text");
        img[sec0 + 8..sec0 + 12].copy_from_slice(&0x1000u32.to_le_bytes());
        img[sec0 + 12..sec0 + 16].copy_from_slice(&0x1000u32.to_le_bytes());
        img[sec0 + 16..sec0 + 20].copy_from_slice(&0x1000u32.to_le_bytes());
        img[sec0 + 20..sec0 + 24].copy_from_slice(&0x1000u32.to_le_bytes());
        img[sec0 + 36..sec0 + 40].copy_from_slice(&(IMAGE_SCN_MEM_EXECUTE | 0x4000_0020).to_le_bytes());

        // .edata section
        let sec1 = sec0 + 40;
        img[sec1..sec1 + 6].copy_from_slice(b".edata");
        img[sec1 + 8..sec1 + 12].copy_from_slice(&0x1000u32.to_le_bytes());
        img[sec1 + 12..sec1 + 16].copy_from_slice(&0x2000u32.to_le_bytes());
        img[sec1 + 16..sec1 + 20].copy_from_slice(&0x1000u32.to_le_bytes());
        img[sec1 + 20..sec1 + 24].copy_from_slice(&0x2000u32.to_le_bytes());
        img[sec1 + 36..sec1 + 40].copy_from_slice(&0x4000_0040u32.to_le_bytes());

        let exp_dir = 0x2000usize;
        let funcs_rva = 0x2040usize;
        let names_rva = 0x2100usize;
        let ords_rva = 0x21C0usize;
        let mut cursor = 0x2240usize;

        fn push_cstr(img: &mut [u8], cursor: &mut usize, s: &str) -> u32 {
            let start = *cursor as u32;
            let bytes = s.as_bytes();
            img[*cursor..*cursor + bytes.len()].copy_from_slice(bytes);
            *cursor += bytes.len();
            img[*cursor] = 0;
            *cursor += 1;
            start
        }

        let mod_name_rva = push_cstr(&mut img, &mut cursor, module_name);
        let n = exports.len() as u32;
        img[exp_dir + 12..exp_dir + 16].copy_from_slice(&mod_name_rva.to_le_bytes());
        img[exp_dir + 16..exp_dir + 20].copy_from_slice(&1u32.to_le_bytes());
        img[exp_dir + 20..exp_dir + 24].copy_from_slice(&n.to_le_bytes());
        img[exp_dir + 24..exp_dir + 28].copy_from_slice(&n.to_le_bytes());
        img[exp_dir + 28..exp_dir + 32].copy_from_slice(&(funcs_rva as u32).to_le_bytes());
        img[exp_dir + 32..exp_dir + 36].copy_from_slice(&(names_rva as u32).to_le_bytes());
        img[exp_dir + 36..exp_dir + 40].copy_from_slice(&(ords_rva as u32).to_le_bytes());

        for (i, &(name, rva, fwd)) in exports.iter().enumerate() {
            let name_rva = push_cstr(&mut img, &mut cursor, name);
            let fn_rva = if let Some(target) = fwd {
                push_cstr(&mut img, &mut cursor, target)
            } else {
                let off = rva as usize;
                img[off..off + 5].copy_from_slice(&[0x48, 0x83, 0xEC, 0x28, 0xC3]);
                rva
            };
            img[funcs_rva + i * 4..funcs_rva + i * 4 + 4].copy_from_slice(&fn_rva.to_le_bytes());
            img[names_rva + i * 4..names_rva + i * 4 + 4].copy_from_slice(&name_rva.to_le_bytes());
            img[ords_rva + i * 2..ords_rva + i * 2 + 2].copy_from_slice(&(i as u16).to_le_bytes());
        }

        assert!(write_va_bytes(ram, cr3, image_base, &img, TranslateOptions64::default()));
    }

    fn setup_call(
        cpu: &mut MockCpu64,
        ram: &mut FlatRam64,
        target_va: u64,
        ret_rip: u64,
        rsp: u64,
        args: &[u64],
    ) {
        cpu.set_rip(target_va);
        cpu.set_reg(Reg64::Rsp, rsp);
        assert!(write_va_u64(ram, cpu.cr3, rsp, ret_rip, TranslateOptions64::default()));
        if let Some(&v) = args.first() {
            cpu.set_reg(Reg64::Rcx, v);
        }
        if let Some(&v) = args.get(1) {
            cpu.set_reg(Reg64::Rdx, v);
        }
        if let Some(&v) = args.get(2) {
            cpu.set_reg(Reg64::R8, v);
        }
        if let Some(&v) = args.get(3) {
            cpu.set_reg(Reg64::R9, v);
        }
        for (i, &v) in args.iter().enumerate().skip(4) {
            let addr = rsp + 0x28 + ((i - 4) as u64) * 8;
            assert!(write_va_u64(ram, cpu.cr3, addr, v, TranslateOptions64::default()));
        }
    }

    #[test]
    fn walks_4k_2m_1g_pages_and_checks_canonical() {
        let mut ram = FlatRam64::new(0x60_0000);
        let mut pt = PtBuilder::new(0x1000);

        let va4k = 0xFFFF_F800_0010_0000u64;
        pt.map_4k(&mut ram, va4k, 0x4_0000, PTE_PRESENT | PTE_WRITABLE);
        let va2m = 0xFFFF_F800_0020_0000u64;
        pt.map_2m(&mut ram, va2m, 0x20_0000, PTE_PRESENT | PTE_WRITABLE);
        let va1g = 0xFFFF_8000_4000_0000u64;
        pt.map_1g(&mut ram, va1g, 0x0, PTE_PRESENT | PTE_WRITABLE);

        let x4k = translate_va64(&ram, pt.cr3, va4k + 0x234, TranslateOptions64::default()).unwrap();
        assert_eq!(x4k.pa, 0x4_0234);
        assert_eq!(x4k.page_size, PageSize64::Size4K);

        let x2m = translate_va64(&ram, pt.cr3, va2m + 0x10_4321, TranslateOptions64::default()).unwrap();
        assert_eq!(x2m.pa, 0x30_4321);
        assert_eq!(x2m.page_size, PageSize64::Size2M);

        let x1g = translate_va64(&ram, pt.cr3, va1g + 0x5000, TranslateOptions64::default()).unwrap();
        assert_eq!(x1g.pa, 0x5000);
        assert_eq!(x1g.page_size, PageSize64::Size1G);

        assert!(!is_canonical_va64(0x0001_0000_0000_0000));
        assert!(translate_va64(&ram, pt.cr3, 0x0001_0000_0000_0000, TranslateOptions64::default()).is_none());
    }

    #[test]
    fn resolves_pe64_exports_and_detects_forwarders() {
        let mut ram = FlatRam64::new(0x20_0000);
        let mut pt = PtBuilder::new(0x1000);
        let base = 0xFFFF_F800_0100_0000u64;
        for i in 0..4u64 {
            pt.map_4k(&mut ram, base + i * 0x1000, 0x4_0000 + i * 0x1000, PTE_PRESENT | PTE_WRITABLE);
        }

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            base,
            "ntoskrnl.exe",
            &[
                ("KeStallExecutionProcessor", 0x1020, None),
                ("ForwardedExport", 0, Some("HAL.HalGetBusData")),
            ],
        );

        let exp = resolve_pe64_export(&ram, pt.cr3, base, "KeStallExecutionProcessor").unwrap();
        assert_eq!(exp.va, base + 0x1020);
        assert!(!exp.forwarded);

        let fwd = resolve_pe64_export(&ram, pt.cr3, base, "ForwardedExport").unwrap();
        assert!(fwd.forwarded);
        assert_eq!(fwd.forwarder.as_deref(), Some("HAL.HalGetBusData"));
    }

    #[test]
    fn reads_ms64_stack_args_and_returns_cleanly() {
        let mut ram = FlatRam64::new(0x20_0000);
        let mut pt = PtBuilder::new(0x1000);
        let stack = 0xFFFF_F880_0001_0000u64;
        pt.map_4k(&mut ram, stack, 0x5_0000, PTE_PRESENT | PTE_WRITABLE);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 0,
            ..Default::default()
        };
        let rsp = stack + 0x800;
        let ret_rip = 0xFFFF_F800_0999_4321u64;
        setup_call(&mut cpu, &mut ram, 0xFFFF_F800_0100_1000, ret_rip, rsp, &[1, 2, 3, 4, 5, 6]);

        let mut ctx = Hle64Context::new(&mut cpu, &mut ram);
        let sum: u64 = (0..6).map(|i| ctx.read_arg(i).unwrap()).sum();
        assert_eq!(sum, 21);
        assert!(ctx.return_to_caller(Some(sum)));
        assert_eq!(cpu.get_reg(Reg64::Rax), 21);
        assert_eq!(cpu.get_rip(), ret_rip);
        assert_eq!(cpu.get_reg(Reg64::Rsp), rsp + 8);
    }

    #[test]
    fn dispatches_win11_boot_traps_and_restores_on_detach() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1000);
        let stack = 0xFFFF_F880_0001_0000u64;
        let data = 0xFFFF_F880_0002_0000u64;
        pt.map_4k(&mut ram, stack, 0x8_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        pt.map_4k(&mut ram, data, 0x8_1000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);

        let ntos = 0xFFFF_F800_0100_0000u64;
        let ci = 0xFFFF_F800_0200_0000u64;
        let newdev = 0x0000_7FF9_0010_0000u64;
        for (va_base, pa_base) in [(ntos, 0x10_0000u64), (ci, 0x11_0000u64), (newdev, 0x12_0000u64)] {
            for i in 0..4u64 {
                pt.map_4k(
                    &mut ram,
                    va_base + i * 0x1000,
                    pa_base + i * 0x1000,
                    PTE_PRESENT | PTE_WRITABLE | PTE_USER,
                );
            }
        }

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            ntos,
            "ntoskrnl.exe",
            &[
                ("KeStallExecutionProcessor", 0x1010, None),
                ("KeQueryPerformanceCounter", 0x1040, None),
                ("DbgPrintEx", 0x1080, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            ci,
            "ci.dll",
            &[("CiValidateImageHeader", 0x1020, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            newdev,
            "newdev.dll",
            &[("ClientSideInstall", 0x1020, None)],
        );

        let mut table = Hle64TrapTable::new();
        assert_eq!(table.install_module_traps(&mut ram, "ntoskrnl.exe", ntos, pt.cr3), 3);
        assert_eq!(table.install_module_traps(&mut ram, "ci.dll", ci, pt.cr3), 1);
        assert_eq!(table.install_module_traps(&mut ram, "newdev.dll", newdev, pt.cr3), 1);

        // Verify UD2 trap bytes patched into ntoskrnl!KeStallExecutionProcessor.
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntos + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 0,
            ..Default::default()
        };
        let rsp = stack + 0x900;
        let ret_rip = 0xFFFF_F800_0777_0000u64;

        // KeStallExecutionProcessor(750)
        setup_call(&mut cpu, &mut ram, ntos + 0x1010, ret_rip, rsp, &[750]);
        assert!(table.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_rip(), ret_rip);

        // KeQueryPerformanceCounter(&freq)
        let freq_va = data + 0x20;
        setup_call(&mut cpu, &mut ram, ntos + 0x1040, ret_rip, rsp, &[freq_va]);
        assert!(table.handle_trap(&mut cpu, &mut ram));
        assert_eq!(read_va_u64(&ram, pt.cr3, freq_va), Some(DEFAULT_QPC_FREQUENCY_HZ));
        let qpc1 = cpu.get_reg(Reg64::Rax);
        assert!(qpc1 > 1000);

        // CiValidateImageHeader -> STATUS_SUCCESS
        setup_call(&mut cpu, &mut ram, ci + 0x1020, ret_rip, rsp, &[0]);
        assert!(table.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), STATUS_SUCCESS);

        // DbgPrintEx
        let fmt_va = data + 0x100;
        assert!(write_va_bytes(&mut ram, pt.cr3, fmt_va, b"win11-hle64 ok\0", TranslateOptions64::default()));
        setup_call(&mut cpu, &mut ram, ntos + 0x1080, ret_rip, rsp, &[12, 3, fmt_va]);
        assert!(table.handle_trap(&mut cpu, &mut ram));
        assert_eq!(table.debug_log().len(), 1);
        assert_eq!(table.debug_log()[0].format, "win11-hle64 ok");

        // newdev!ClientSideInstall at CPL 3 -> TRUE (1)
        cpu.cpl = 3;
        setup_call(&mut cpu, &mut ram, newdev + 0x1020, ret_rip, rsp, &[]);
        assert!(table.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);

        let tel = table.telemetry();
        assert_eq!(tel.total_hits, 5);
        assert_eq!(tel.total_declines, 0);
        assert_eq!(tel.per_trap["ntoskrnl.exe!KeStallExecutionProcessor"].saved_us, 750);
        assert!(tel.total_saved_us >= 51_000);

        // Detach restores original prologue bytes.
        assert_eq!(table.detach_all(&mut ram), 5);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntos + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            vec![0x48, 0x83]
        );
    }

    #[test]
    fn vibe_cpu_hle64_bridge_dispatch() {
        let mut ram = FlatRam64::new(0x10_0000);
        let mut pt = PtBuilder::new(0x1_0000);
        let code_va = 0xFFFF_F800_0100_0000u64;
        let stack_va = 0xFFFF_F800_0200_0000u64;
        let data_va = 0xFFFF_F800_0300_0000u64;
        pt.map_4k(&mut ram, code_va, 0x4_0000, PTE_PRESENT | PTE_WRITABLE);
        pt.map_4k(&mut ram, stack_va, 0x5_0000, PTE_PRESENT | PTE_WRITABLE);
        pt.map_4k(&mut ram, data_va, 0x6_0000, PTE_PRESENT | PTE_WRITABLE);

        let mut bridge = Hle64Bridge::new().with_opcode(&TRAP_OPCODE_INT3_NOP);
        assert!(!bridge.is_active());

        let trap_va = code_va + 0x100;
        assert!(bridge.install_trap_at_va(
            &mut ram,
            trap_va,
            pt.cr3,
            "ntoskrnl.exe",
            "KeQueryPerformanceCounter",
            Win11TrapKind::KeQueryPerformanceCounter,
            false,
        ));
        assert!(bridge.is_active());

        let mut cpu = vibe_cpu::Cpu::new(vibe_cpu::Mode::Bits64);
        cpu.sys.cr3 = pt.cr3;
        cpu.sys.cpl = 0;
        let rsp = stack_va + 0x800;
        let ret_rip = code_va + 0x500;
        assert!(write_va_u64(
            &mut ram,
            pt.cr3,
            rsp,
            ret_rip,
            TranslateOptions64::default(),
        ));
        cpu.gpr[Reg64::Rsp as usize] = rsp;
        cpu.gpr[Reg64::Rcx as usize] = data_va + 0x40;
        cpu.rip = trap_va;

        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.rip, ret_rip);
        assert_eq!(cpu.gpr[Reg64::Rsp as usize], rsp + 8);
        assert_eq!(cpu.gpr[Reg64::Rax as usize], 1100);
        assert_eq!(read_va_u64(&ram, pt.cr3, data_va + 0x40), Some(DEFAULT_QPC_FREQUENCY_HZ));
        assert_eq!(bridge.telemetry().total_hits, 1);

        assert!(bridge.uninstall_trap(&mut ram, trap_va));
        assert!(!bridge.is_active());
    }
}
