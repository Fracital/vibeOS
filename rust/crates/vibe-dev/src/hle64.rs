//! 64-bit live in-VM Windows 11 HRT trap bridge for vibe-dev.
//!
//! Mirrors `src/dos/guestKernelHle64.ts`:
//! - 4-level x86-64 PML4/PDPT/PD/PT page-table walker (4 KiB, 2 MiB, and 1 GiB pages).
//! - PE32+ (`0x020B`) export table resolver for 64-bit guest modules.
//! - Microsoft x64 ABI frame helper (`RCX`, `RDX`, `R8`, `R9`, `[RSP + 0x28..]`, `RAX`, stack pop).
//! - 2-byte prologue trap patching (`0x0F 0x0B` default) with original-byte restore and
//!   Windows 11 boot-accelerator handlers plus per-trap hit and saved-time telemetry.

use std::collections::{HashMap, HashSet, VecDeque};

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
pub const DEFAULT_TICK_STEP_MS: u64 = 1;

const MAX_BULK_OP_BYTES: usize = 16 * 1024 * 1024;
const MAX_STRING_SCAN_LEN: usize = 1024 * 1024;
const MAX_STR_COPY_UNITS: usize = 16_384;

// 64-bit Windows TEB field offsets relative to GS base.
const TEB64_PROCESS_ID_OFF: u64 = 0x40;
const TEB64_THREAD_ID_OFF: u64 = 0x48;
const TEB64_LAST_ERROR_OFF: u64 = 0x68;
const TEB64_TLS_SLOTS_OFF: u64 = 0x1480;
const TEB_TLS_SLOT_COUNT: u32 = 64;

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

/// Computes IEEE 802.3 CRC-32 matching Windows `RtlComputeCrc32`.
pub fn rtl_compute_crc32(partial_crc: u32, data: &[u8]) -> u32 {
    let mut crc = !partial_crc;
    for &b in data {
        let idx = ((crc ^ (b as u32)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
    }
    !crc
}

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

fn read_phys_u16<M: GuestPhysMem64 + ?Sized>(phys: &M, pa: u64) -> Option<u16> {
    let mut buf = [0u8; 2];
    if !phys.read_phys_bytes(pa, &mut buf) {
        return None;
    }
    Some(u16::from_le_bytes(buf))
}

fn read_phys_u32<M: GuestPhysMem64 + ?Sized>(phys: &M, pa: u64) -> Option<u32> {
    let mut buf = [0u8; 4];
    if !phys.read_phys_bytes(pa, &mut buf) {
        return None;
    }
    Some(u32::from_le_bytes(buf))
}

fn read_phys_u64<M: GuestPhysMem64 + ?Sized>(phys: &M, pa: u64) -> Option<u64> {
    let mut buf = [0u8; 8];
    if !phys.read_phys_bytes(pa, &mut buf) {
        return None;
    }
    Some(u64::from_le_bytes(buf))
}

fn canonical_va_from_indices(i4: u64, i3: u64, i2: u64, i1: u64) -> u64 {
    let raw = (i4 << 39) | (i3 << 30) | (i2 << 21) | (i1 << 12);
    if (i4 & 0x100) != 0 {
        raw | CANONICAL_HIGH_MASK
    } else {
        raw
    }
}

fn canonical_auto_module_name(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ntoskrnl.exe" | "ntkrnlmp.exe" => Some("ntoskrnl.exe"),
        "hal.dll" | "halmacpi.dll" | "halapic.dll" | "halaacpi.dll" => Some("hal.dll"),
        "ntdll.dll" => Some("ntdll.dll"),
        "kernel32.dll" => Some("kernel32.dll"),
        "kernelbase.dll" => Some("kernelbase.dll"),
        "msvcrt.dll" => Some("msvcrt.dll"),
        "ucrtbase.dll" => Some("ucrtbase.dll"),
        "win32k.sys" => Some("win32k.sys"),
        "win32kfull.sys" => Some("win32kfull.sys"),
        "win32kbase.sys" => Some("win32kbase.sys"),
        "ci.dll" => Some("ci.dll"),
        "newdev.dll" => Some("newdev.dll"),
        "user32.dll" => Some("user32.dll"),
        "gdi32.dll" => Some("gdi32.dll"),
        "comctl32.dll" => Some("comctl32.dll"),
        "uxtheme.dll" => Some("uxtheme.dll"),
        "msimg32.dll" => Some("msimg32.dll"),
        "dwmapi.dll" => Some("dwmapi.dll"),
        "shell32.dll" => Some("shell32.dll"),
        "shlwapi.dll" => Some("shlwapi.dll"),
        "ole32.dll" => Some("ole32.dll"),
        _ => None,
    }
}

const KNOWN_NTOSKRNL_X64_BASES: &[u64] = &[
    // Windows XP x64 / Server 2003 x64 (NT 5.2)
    0xFFFF_F800_0080_0000,
    0xFFFF_F800_0040_0000,
    0xFFFF_F800_0100_0000,
    0xFFFF_F800_0180_0000,
    // Windows Vista / 7 / 8.x / 10 / 11 common bases
    0xFFFF_F800_0200_0000,
    0xFFFF_F800_0260_0000,
    0xFFFF_F800_0280_0000,
    0xFFFF_F800_02C0_0000,
    0xFFFF_F800_0300_0000,
    0xFFFF_F800_0400_0000,
    0xFFFF_F800_0000_0000,
];

/// Hard upper bound for the physical RAM fallback scan when `PsLoadedModuleList`
/// cannot be resolved (16 MiB = 4,096 pages instead of scanning 1 GiB / 262,144 pages).
const MAX_AUTO_DISCOVER_FALLBACK_BYTES: u64 = 16 * 1024 * 1024;
const MAX_PS_LOADED_MODULES: usize = 512;
const SPS64_ACCEPT_NOEXCLUDE: u64 = 2;

/// Walks x64 `ntoskrnl!PsLoadedModuleList` (`KLDR_DATA_TABLE_ENTRY`:
/// `InLoadOrderLinks` at `+0x00`, `DllBase` at `+0x30`, `BaseDllName` at `+0x58`).
fn collect_ps_loaded_modules<M: GuestPhysMem64 + ?Sized>(
    phys: &M,
    cr3: u64,
    ntos_va: u64,
) -> Option<Vec<(u64, &'static str)>> {
    let list_export = resolve_pe64_export(phys, cr3, ntos_va, "PsLoadedModuleList")?;
    let head = list_export.va;
    if !is_canonical_va64(head) {
        return None;
    }
    let mut entry = read_va_u64(phys, cr3, head)?;
    let mut out = Vec::new();
    let opts = TranslateOptions64::default();

    for _ in 0..MAX_PS_LOADED_MODULES {
        if entry == 0 || entry == head || !is_canonical_va64(entry) {
            break;
        }
        let Some(dll_base) = read_va_u64(phys, cr3, entry.wrapping_add(0x30)) else {
            break;
        };
        let name_len = read_va_u16(phys, cr3, entry.wrapping_add(0x58)).unwrap_or(0) as usize;
        let name_buf = read_va_u64(phys, cr3, entry.wrapping_add(0x60)).unwrap_or(0);
        if dll_base != 0
            && (dll_base & 0xFFF) == 0
            && is_canonical_va64(dll_base)
            && name_len > 0
            && name_len <= 256
            && (name_len & 1) == 0
            && is_canonical_va64(name_buf)
            && let Some(raw) = read_va_bytes(phys, cr3, name_buf, name_len, opts)
        {
            let mut name = String::with_capacity(raw.len() / 2);
            for chunk in raw.chunks_exact(2) {
                let code = u16::from_le_bytes([chunk[0], chunk[1]]);
                if code == 0 {
                    break;
                }
                if let Some(ch) = char::from_u32(code as u32) {
                    name.push(ch);
                }
            }
            if let Some(canonical) = canonical_auto_module_name(&name) {
                out.push((dll_base, canonical));
            }
        }
        let Some(next) = read_va_u64(phys, cr3, entry) else {
            break;
        };
        entry = next;
    }

    Some(out)
}

/// Checks whether physical address `pa` begins a PE32+ image with an export directory.
/// Returns `Some(optional_header_image_base)` on a match.
fn probe_pe64_header_phys(phys: &dyn GuestPhysMem64, pa: u64) -> Option<u64> {
    if read_phys_u16(phys, pa)? != IMAGE_DOS_SIGNATURE {
        return None;
    }
    let e_lfanew = read_phys_u32(phys, pa.checked_add(0x3C)?)?;
    if !(0x40..=0x4000).contains(&e_lfanew) {
        return None;
    }
    let nt_pa = pa.checked_add(e_lfanew as u64)?;
    if read_phys_u32(phys, nt_pa)? != IMAGE_NT_SIGNATURE {
        return None;
    }
    let opt_size = read_phys_u16(phys, nt_pa.checked_add(20)?)?;
    if opt_size < 0x78 {
        return None;
    }
    let opt_pa = nt_pa.checked_add(24)?;
    if read_phys_u16(phys, opt_pa)? != IMAGE_NT_OPTIONAL_HDR64_MAGIC {
        return None;
    }
    let num_rva_and_sizes = read_phys_u32(phys, opt_pa.checked_add(108)?)?;
    if num_rva_and_sizes < 1 {
        return None;
    }
    let export_dir_rva = read_phys_u32(phys, opt_pa.checked_add(112)?)?;
    let export_dir_size = read_phys_u32(phys, opt_pa.checked_add(116)?)?;
    if export_dir_rva == 0 || export_dir_size == 0 {
        return None;
    }
    let opt_image_base = read_phys_u64(phys, opt_pa.checked_add(24)?)?;
    Some(opt_image_base)
}

/// Walks the 4-level page table rooted at `cr3` to find virtual addresses mapping
/// any physical 4 KiB page in `target_pas`.
fn find_vas_for_phys_pages(
    phys: &dyn GuestPhysMem64,
    cr3: u64,
    target_pas: &HashSet<u64>,
) -> Vec<u64> {
    if target_pas.is_empty() {
        return Vec::new();
    }
    let ram_size = phys.size() as u64;
    let pml4_base = cr3 & PHYS_MASK_4K;
    if pml4_base == 0 || pml4_base.saturating_add(0x1000) > ram_size {
        return Vec::new();
    }

    let mut sorted_pas: Vec<u64> = target_pas.iter().copied().collect();
    sorted_pas.sort_unstable();

    let mut pml4_buf = [0u8; 0x1000];
    if !phys.read_phys_bytes(pml4_base, &mut pml4_buf) {
        return Vec::new();
    }

    let mut pdpt_buf = [0u8; 0x1000];
    let mut pd_buf = [0u8; 0x1000];
    let mut pt_buf = [0u8; 0x1000];
    let mut found_vas = Vec::new();

    for i4 in 0..512u64 {
        let off4 = (i4 as usize) * 8;
        let pml4e = u64::from_le_bytes(pml4_buf[off4..off4 + 8].try_into().unwrap());
        if (pml4e & PTE_PRESENT) == 0 {
            continue;
        }
        let pdpt_base = pml4e & PHYS_MASK_4K;
        // Skip recursive self-reference PML4 entries used by Windows.
        if pdpt_base == pml4_base || pdpt_base.saturating_add(0x1000) > ram_size {
            continue;
        }
        if !phys.read_phys_bytes(pdpt_base, &mut pdpt_buf) {
            continue;
        }

        for i3 in 0..512u64 {
            let off3 = (i3 as usize) * 8;
            let pdpte = u64::from_le_bytes(pdpt_buf[off3..off3 + 8].try_into().unwrap());
            if (pdpte & PTE_PRESENT) == 0 {
                continue;
            }
            if (pdpte & PTE_PAGE_SIZE) != 0 {
                let base_pa = pdpte & PHYS_MASK_1G;
                let end_pa = base_pa.saturating_add(PageSize64::Size1G.bytes());
                let start_idx = sorted_pas.partition_point(|&pa| pa < base_pa);
                for &pa in &sorted_pas[start_idx..] {
                    if pa >= end_pa {
                        break;
                    }
                    let va_base = canonical_va_from_indices(i4, i3, 0, 0);
                    found_vas.push(va_base.wrapping_add(pa - base_pa));
                }
                continue;
            }

            let pd_base = pdpte & PHYS_MASK_4K;
            if pd_base == pml4_base || pd_base.saturating_add(0x1000) > ram_size {
                continue;
            }
            if !phys.read_phys_bytes(pd_base, &mut pd_buf) {
                continue;
            }

            for i2 in 0..512u64 {
                let off2 = (i2 as usize) * 8;
                let pde = u64::from_le_bytes(pd_buf[off2..off2 + 8].try_into().unwrap());
                if (pde & PTE_PRESENT) == 0 {
                    continue;
                }
                if (pde & PTE_PAGE_SIZE) != 0 {
                    let base_pa = pde & PHYS_MASK_2M;
                    let end_pa = base_pa.saturating_add(PageSize64::Size2M.bytes());
                    let start_idx = sorted_pas.partition_point(|&pa| pa < base_pa);
                    for &pa in &sorted_pas[start_idx..] {
                        if pa >= end_pa {
                            break;
                        }
                        let va_base = canonical_va_from_indices(i4, i3, i2, 0);
                        found_vas.push(va_base.wrapping_add(pa - base_pa));
                    }
                    continue;
                }

                let pt_base = pde & PHYS_MASK_4K;
                if pt_base == pml4_base || pt_base.saturating_add(0x1000) > ram_size {
                    continue;
                }
                if !phys.read_phys_bytes(pt_base, &mut pt_buf) {
                    continue;
                }

                for i1 in 0..512u64 {
                    let off1 = (i1 as usize) * 8;
                    let pte = u64::from_le_bytes(pt_buf[off1..off1 + 8].try_into().unwrap());
                    if (pte & PTE_PRESENT) == 0 {
                        continue;
                    }
                    let page_pa = pte & PHYS_MASK_4K;
                    if target_pas.contains(&page_pa) {
                        found_vas.push(canonical_va_from_indices(i4, i3, i2, i1));
                    }
                }
            }
        }
    }

    found_vas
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
    if va == 0 || max_len == 0 {
        return None;
    }
    let mut bytes = Vec::new();
    let mut cur = va;
    let mut remaining = max_len;
    let opts = TranslateOptions64::default();
    while remaining > 0 {
        let page_left = 0x1000usize - (cur as usize & 0x0FFF);
        let chunk_len = remaining.min(page_left);
        let Some(chunk) = read_va_bytes(phys, cr3, cur, chunk_len, opts) else {
            if bytes.is_empty() {
                return None;
            }
            break;
        };
        if let Some(nul) = chunk.iter().position(|&b| b == 0) {
            bytes.extend_from_slice(&chunk[..nul]);
            break;
        }
        bytes.extend_from_slice(&chunk);
        cur = cur.wrapping_add(chunk_len as u64);
        remaining -= chunk_len;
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
    fn get_gs_base(&self) -> u64 {
        0
    }
}

#[derive(Clone, Debug, Default)]
pub struct MockCpu64 {
    pub regs: [u64; 16],
    pub rip: u64,
    pub cr3: u64,
    pub cpl: u8,
    pub gs_base: u64,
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

    fn get_gs_base(&self) -> u64 {
        self.gs_base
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

    fn get_gs_base(&self) -> u64 {
        self.seg[vibe_cpu::GS].base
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

    fn access_opts(&self, write: bool) -> TranslateOptions64 {
        TranslateOptions64 {
            write,
            user: self.cpu.get_cpl() == 3,
        }
    }

    pub fn read_bytes(&self, va: u64, len: usize) -> Option<Vec<u8>> {
        read_va_bytes(self.phys, self.cr3, va, len, self.access_opts(false))
    }

    pub fn write_bytes(&mut self, va: u64, data: &[u8]) -> bool {
        write_va_bytes(self.phys, self.cr3, va, data, self.access_opts(true))
    }

    pub fn write_u64(&mut self, va: u64, value: u64) -> bool {
        write_va_u64(self.phys, self.cr3, va, value, self.access_opts(true))
    }

    pub fn read_u32(&self, va: u64) -> Option<u32> {
        let bytes = self.read_bytes(va, 4)?;
        Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    pub fn read_u64(&self, va: u64) -> Option<u64> {
        let bytes = self.read_bytes(va, 8)?;
        Some(u64::from_le_bytes([
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]))
    }

    pub fn write_u32(&mut self, va: u64, value: u32) -> bool {
        self.write_bytes(va, &value.to_le_bytes())
    }

    pub fn read_zstr_bytes(&self, va: u64, wide: bool, max_units: usize) -> Option<Vec<u8>> {
        if va == 0 {
            return None;
        }
        let unit = if wide { 2usize } else { 1usize };
        let mut out = Vec::new();
        let mut units = 0usize;
        while units < max_units {
            let cur = va.wrapping_add((units * unit) as u64);
            let ch = self.read_bytes(cur, unit)?;
            out.extend_from_slice(&ch);
            let val = if wide {
                u16::from_le_bytes([ch[0], ch[1]])
            } else {
                ch[0] as u16
            };
            if val == 0 {
                return Some(out);
            }
            units += 1;
        }
        None
    }

    /// Scans a NUL-terminated ASCII/UTF-8 string page-by-page without walking page tables per byte.
    pub fn scan_strlen(&self, va: u64, max_len: usize) -> Option<usize> {
        if va == 0 {
            return None;
        }
        let opts = self.access_opts(false);
        let mut cur_va = va;
        let mut total = 0usize;
        let mut buf = [0u8; 4096];

        while total < max_len {
            let xlat = translate_va64(self.phys, self.cr3, cur_va, opts)?;
            let page_bytes = xlat.page_size.bytes();
            let in_page = (cur_va & (page_bytes - 1)) as usize;
            let page_rem = (page_bytes as usize) - in_page;
            let chunk = page_rem.min(buf.len()).min(max_len - total);
            if !self.phys.read_phys_bytes(xlat.pa, &mut buf[..chunk]) {
                return None;
            }
            if let Some(pos) = buf[..chunk].iter().position(|&b| b == 0) {
                return Some(total + pos);
            }
            total += chunk;
            cur_va = cur_va.wrapping_add(chunk as u64);
        }
        None
    }

    /// Scans a NUL-terminated UTF-16LE wide string page-by-page, returning code units before NUL.
    pub fn scan_wcslen(&self, va: u64, max_chars: usize) -> Option<usize> {
        if va == 0 {
            return None;
        }
        let opts = self.access_opts(false);
        let mut cur_va = va;
        let mut chars = 0usize;
        let mut pending_lo: Option<u8> = None;
        let mut buf = [0u8; 4096];

        while chars < max_chars {
            let xlat = translate_va64(self.phys, self.cr3, cur_va, opts)?;
            let page_bytes = xlat.page_size.bytes();
            let in_page = (cur_va & (page_bytes - 1)) as usize;
            let page_rem = (page_bytes as usize) - in_page;
            let max_bytes = (max_chars - chars)
                .saturating_mul(2)
                .saturating_add(usize::from(pending_lo.is_some()));
            let chunk = page_rem.min(buf.len()).min(max_bytes);
            if !self.phys.read_phys_bytes(xlat.pa, &mut buf[..chunk]) {
                return None;
            }

            let mut idx = 0usize;
            if let Some(lo) = pending_lo.take() {
                if chunk == 0 {
                    return None;
                }
                let code = u16::from_le_bytes([lo, buf[0]]);
                if code == 0 {
                    return Some(chars);
                }
                chars += 1;
                idx = 1;
            }
            while idx + 1 < chunk {
                if chars >= max_chars {
                    return None;
                }
                let code = u16::from_le_bytes([buf[idx], buf[idx + 1]]);
                if code == 0 {
                    return Some(chars);
                }
                chars += 1;
                idx += 2;
            }
            if idx < chunk {
                pending_lo = Some(buf[idx]);
            }
            cur_va = cur_va.wrapping_add(chunk as u64);
        }
        None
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
    Memcpy,
    Memset,
    RtlFillMemory,
    RtlZeroMemory,
    Memcmp,
    RtlCompareMemory,
    Strlen,
    Wcslen,
    RtlComputeCrc32,
    GetTickCount,
    GetTickCount64,
    QueryPerformanceFrequency,
    SystemParametersInfo,
    AnimateWindow,
    SetLayeredWindowAttributes,
    SetTimer,
    DwmFlush,
    GdiFlush,
    AlphaBlend,
    TransparentBlt,
    GradientFill,
    EngSetPointerShape,
    EngMovePointer,
    InterlockedIncrement,
    InterlockedDecrement,
    InterlockedExchange,
    InterlockedCompareExchange,
    GetLastError,
    SetLastError,
    GetCurrentThreadId,
    GetCurrentProcessId,
    TlsGetValue,
    TlsSetValue,
    SetRectEmpty,
    LstrcpyA,
    LstrcpyW,
    LstrcatA,
    LstrcatW,
    StrCmpA,
    StrCmpIA,
    StrCmpW,
    StrCmpIW,
    StrCpyNA,
    StrCpyNW,
    PathFindFileNameA,
    PathFindFileNameW,
    PathFindExtensionA,
    PathFindExtensionW,
    StrChrA,
    StrChrW,
    StrRChrA,
    StrRChrW,
    Strcmp,
    Wcscmp,
    Memchr,
    RtlEqualMemory,
    RtlFillMemoryUlong,
    IsEqualGUID,
    ILGetSize,
    ILFindLastID,
    RtlInitUnicodeString,
    RtlInitAnsiString,
    SubtractRect,
    PtInRect,
    EqualRect,
    CopyRect,
    IsRectEmpty,
    SetRect,
    OffsetRect,
    InflateRect,
    IntersectRect,
    UnionRect,
    StrCmpNA,
    StrCmpNW,
    StrCmpNIA,
    StrCmpNIW,
    StrStrA,
    StrStrW,
    PathIsRelativeA,
    PathIsRelativeW,
    PathIsRootA,
    PathIsRootW,
    CharNextA,
    CharNextW,
    CharPrevA,
    CharPrevW,
    Strncmp,
    Wcsncmp,
    Strchr,
    Wcschr,
    Strrchr,
    Wcsrchr,
    Stricmp,
    Wcsicmp,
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

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Hle64CursorState {
    pub visible: bool,
    pub x: i32,
    pub y: i32,
    pub shape_serial: u64,
    pub move_count: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hle64TrapProfile {
    Win11,
    Nt52,
}

pub struct Hle64TrapTable {
    pub trap_opcode: Vec<u8>,
    pub qpc_frequency_hz: u64,
    pub qpc_step_ticks: u64,
    pub tick_step_ms: u64,
    pub max_boot_sleep_ms: u64,
    pub max_debug_log_entries: usize,
    qpc_counter: u64,
    tick_count_ms: u64,
    active_trap_count: usize,
    cursor64: Hle64CursorState,
    specs: HashMap<String, (Win11TrapKind, bool)>,
    traps_by_va: HashMap<u64, Hle64TrapEntry>,
    active_trap_pas: std::collections::HashSet<u64>,
    min_trap_va: u64,
    max_trap_va: u64,
    debug_log: VecDeque<DebugPrintRecord64>,
}

impl Default for Hle64TrapTable {
    fn default() -> Self {
        Self::new()
    }
}

impl Hle64TrapTable {
    pub fn new() -> Self {
        Self::with_profile(Hle64TrapProfile::Win11)
    }

    pub fn new_nt52() -> Self {
        Self::with_profile(Hle64TrapProfile::Nt52)
    }

    pub fn with_profile(profile: Hle64TrapProfile) -> Self {
        let mut table = Self {
            trap_opcode: TRAP_OPCODE_UD2.to_vec(),
            qpc_frequency_hz: DEFAULT_QPC_FREQUENCY_HZ,
            qpc_step_ticks: DEFAULT_QPC_STEP_TICKS,
            tick_step_ms: DEFAULT_TICK_STEP_MS,
            max_boot_sleep_ms: 5000,
            max_debug_log_entries: 256,
            qpc_counter: 1000,
            tick_count_ms: 1000,
            active_trap_count: 0,
            cursor64: Hle64CursorState::default(),
            specs: HashMap::new(),
            traps_by_va: HashMap::new(),
            active_trap_pas: std::collections::HashSet::new(),
            min_trap_va: u64::MAX,
            max_trap_va: 0,
            debug_log: VecDeque::new(),
        };
        match profile {
            Hle64TrapProfile::Win11 => table.register_default_win11_traps(),
            Hle64TrapProfile::Nt52 => table.register_default_nt52_traps(),
        }
        table
    }

    pub fn cursor_state(&self) -> &Hle64CursorState {
        &self.cursor64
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

    fn register_win32k_cursor_traps(&mut self) {
        // 64-bit win32k software cursor suppression traps matching src/dos/guestKernelHle64.ts:
        // always return SPS_ACCEPT_NOEXCLUDE (2) from EngSetPointerShape and swallow EngMovePointer.
        for &win32k_mod in &["win32k.sys", "win32kfull.sys", "win32kbase.sys"] {
            self.register_spec(
                win32k_mod,
                "EngSetPointerShape",
                Win11TrapKind::EngSetPointerShape,
                false,
            );
            self.register_spec(
                win32k_mod,
                "EngMovePointer",
                Win11TrapKind::EngMovePointer,
                false,
            );
        }
    }

    /// Safe kernel-only trap profile for Windows XP x64 / Server 2003 x64 (NT 5.2).
    /// Keeps kernel cursor suppression and stall/QPC traps separate from user-mode
    /// `ntdll.dll` UD2 traps that can stall NT 5.2 hot paths.
    pub fn register_default_nt52_traps(&mut self) {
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
            "hal.dll",
            "KeQueryPerformanceCounter",
            Win11TrapKind::KeQueryPerformanceCounter,
            false,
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
        self.register_win32k_cursor_traps();
    }

    pub fn register_default_win11_traps(&mut self) {
        self.register_win32k_cursor_traps();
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
            "hal.dll",
            "KeQueryPerformanceCounter",
            Win11TrapKind::KeQueryPerformanceCounter,
            false,
        );
        self.register_spec(
            "ntdll.dll",
            "NtDelayExecution",
            Win11TrapKind::NtDelayExecution,
            true,
        );

        // Bulk memory, string, and CRC32 hot exports for kernel and user modules.
        for &(module, user_mode) in &[("ntoskrnl.exe", false), ("ntdll.dll", true)] {
            self.register_spec(module, "memcpy", Win11TrapKind::Memcpy, user_mode);
            self.register_spec(module, "memmove", Win11TrapKind::Memcpy, user_mode);
            self.register_spec(module, "RtlCopyMemory", Win11TrapKind::Memcpy, user_mode);
            self.register_spec(module, "RtlMoveMemory", Win11TrapKind::Memcpy, user_mode);
            self.register_spec(module, "memset", Win11TrapKind::Memset, user_mode);
            self.register_spec(module, "RtlFillMemory", Win11TrapKind::RtlFillMemory, user_mode);
            self.register_spec(module, "RtlZeroMemory", Win11TrapKind::RtlZeroMemory, user_mode);
            self.register_spec(module, "memcmp", Win11TrapKind::Memcmp, user_mode);
            self.register_spec(
                module,
                "RtlCompareMemory",
                Win11TrapKind::RtlCompareMemory,
                user_mode,
            );
            self.register_spec(module, "strlen", Win11TrapKind::Strlen, user_mode);
            self.register_spec(module, "wcslen", Win11TrapKind::Wcslen, user_mode);
            self.register_spec(
                module,
                "RtlComputeCrc32",
                Win11TrapKind::RtlComputeCrc32,
                user_mode,
            );
            self.register_spec(
                module,
                "RtlEqualMemory",
                Win11TrapKind::RtlEqualMemory,
                user_mode,
            );
            self.register_spec(
                module,
                "RtlFillMemoryUlong",
                Win11TrapKind::RtlFillMemoryUlong,
                user_mode,
            );
            self.register_spec(module, "strcmp", Win11TrapKind::Strcmp, user_mode);
            self.register_spec(module, "wcscmp", Win11TrapKind::Wcscmp, user_mode);
            self.register_spec(module, "memchr", Win11TrapKind::Memchr, user_mode);
            self.register_spec(
                module,
                "RtlInitUnicodeString",
                Win11TrapKind::RtlInitUnicodeString,
                user_mode,
            );
            self.register_spec(
                module,
                "RtlInitAnsiString",
                Win11TrapKind::RtlInitAnsiString,
                user_mode,
            );
            self.register_spec(module, "strncmp", Win11TrapKind::Strncmp, user_mode);
            self.register_spec(module, "wcsncmp", Win11TrapKind::Wcsncmp, user_mode);
            self.register_spec(module, "strchr", Win11TrapKind::Strchr, user_mode);
            self.register_spec(module, "wcschr", Win11TrapKind::Wcschr, user_mode);
            self.register_spec(module, "strrchr", Win11TrapKind::Strrchr, user_mode);
            self.register_spec(module, "wcsrchr", Win11TrapKind::Wcsrchr, user_mode);
            self.register_spec(module, "_stricmp", Win11TrapKind::Stricmp, user_mode);
            self.register_spec(module, "_wcsicmp", Win11TrapKind::Wcsicmp, user_mode);
        }

        for &module in &["kernel32.dll", "kernelbase.dll"] {
            self.register_spec(module, "RtlCopyMemory", Win11TrapKind::Memcpy, true);
            self.register_spec(module, "RtlMoveMemory", Win11TrapKind::Memcpy, true);
            self.register_spec(module, "RtlFillMemory", Win11TrapKind::RtlFillMemory, true);
            self.register_spec(module, "RtlZeroMemory", Win11TrapKind::RtlZeroMemory, true);
            self.register_spec(
                module,
                "RtlEqualMemory",
                Win11TrapKind::RtlEqualMemory,
                true,
            );
            self.register_spec(
                module,
                "RtlFillMemoryUlong",
                Win11TrapKind::RtlFillMemoryUlong,
                true,
            );
            self.register_spec(module, "GetTickCount", Win11TrapKind::GetTickCount, true);
            self.register_spec(module, "GetTickCount64", Win11TrapKind::GetTickCount64, true);
            self.register_spec(
                module,
                "QueryPerformanceFrequency",
                Win11TrapKind::QueryPerformanceFrequency,
                true,
            );
        }

        for &module in &["msvcrt.dll", "ucrtbase.dll"] {
            self.register_spec(module, "memcpy", Win11TrapKind::Memcpy, true);
            self.register_spec(module, "memmove", Win11TrapKind::Memcpy, true);
            self.register_spec(module, "memset", Win11TrapKind::Memset, true);
            self.register_spec(module, "memcmp", Win11TrapKind::Memcmp, true);
            self.register_spec(module, "memchr", Win11TrapKind::Memchr, true);
            self.register_spec(module, "strlen", Win11TrapKind::Strlen, true);
            self.register_spec(module, "wcslen", Win11TrapKind::Wcslen, true);
            self.register_spec(module, "strcmp", Win11TrapKind::Strcmp, true);
            self.register_spec(module, "wcscmp", Win11TrapKind::Wcscmp, true);
            self.register_spec(module, "strncmp", Win11TrapKind::Strncmp, true);
            self.register_spec(module, "wcsncmp", Win11TrapKind::Wcsncmp, true);
            self.register_spec(module, "strchr", Win11TrapKind::Strchr, true);
            self.register_spec(module, "wcschr", Win11TrapKind::Wcschr, true);
            self.register_spec(module, "strrchr", Win11TrapKind::Strrchr, true);
            self.register_spec(module, "wcsrchr", Win11TrapKind::Wcsrchr, true);
            self.register_spec(module, "_stricmp", Win11TrapKind::Stricmp, true);
            self.register_spec(module, "_wcsicmp", Win11TrapKind::Wcsicmp, true);
        }

        for &module in &["win32k.sys", "win32kfull.sys", "win32kbase.sys"] {
            self.register_spec(module, "memcpy", Win11TrapKind::Memcpy, false);
            self.register_spec(module, "memmove", Win11TrapKind::Memcpy, false);
            self.register_spec(module, "memset", Win11TrapKind::Memset, false);
            self.register_spec(module, "memcmp", Win11TrapKind::Memcmp, false);
        }

        // Fast-UI traps for Win7/8.1/10/11 user-mode graphics and windowing modules.
        self.register_spec(
            "user32.dll",
            "SystemParametersInfoW",
            Win11TrapKind::SystemParametersInfo,
            true,
        );
        self.register_spec(
            "user32.dll",
            "SystemParametersInfoA",
            Win11TrapKind::SystemParametersInfo,
            true,
        );
        self.register_spec(
            "user32.dll",
            "AnimateWindow",
            Win11TrapKind::AnimateWindow,
            true,
        );
        self.register_spec(
            "user32.dll",
            "SetLayeredWindowAttributes",
            Win11TrapKind::SetLayeredWindowAttributes,
            true,
        );
        self.register_spec("user32.dll", "SetTimer", Win11TrapKind::SetTimer, true);
        self.register_spec("dwmapi.dll", "DwmFlush", Win11TrapKind::DwmFlush, true);
        self.register_spec("gdi32.dll", "GdiFlush", Win11TrapKind::GdiFlush, true);
        self.register_spec("msimg32.dll", "AlphaBlend", Win11TrapKind::AlphaBlend, true);
        self.register_spec(
            "msimg32.dll",
            "TransparentBlt",
            Win11TrapKind::TransparentBlt,
            true,
        );
        self.register_spec(
            "msimg32.dll",
            "GradientFill",
            Win11TrapKind::GradientFill,
            true,
        );

        // shlwapi.dll pure leaf string and path helpers.
        self.register_spec("shlwapi.dll", "StrCmpA", Win11TrapKind::StrCmpA, true);
        self.register_spec("shlwapi.dll", "StrCmpIA", Win11TrapKind::StrCmpIA, true);
        self.register_spec("shlwapi.dll", "StrCmpW", Win11TrapKind::StrCmpW, true);
        self.register_spec("shlwapi.dll", "StrCmpIW", Win11TrapKind::StrCmpIW, true);
        self.register_spec("shlwapi.dll", "StrCpyNA", Win11TrapKind::StrCpyNA, true);
        self.register_spec("shlwapi.dll", "StrCpyNW", Win11TrapKind::StrCpyNW, true);
        self.register_spec(
            "shlwapi.dll",
            "PathFindFileNameA",
            Win11TrapKind::PathFindFileNameA,
            true,
        );
        self.register_spec(
            "shlwapi.dll",
            "PathFindFileNameW",
            Win11TrapKind::PathFindFileNameW,
            true,
        );
        self.register_spec(
            "shlwapi.dll",
            "PathFindExtensionA",
            Win11TrapKind::PathFindExtensionA,
            true,
        );
        self.register_spec(
            "shlwapi.dll",
            "PathFindExtensionW",
            Win11TrapKind::PathFindExtensionW,
            true,
        );
        self.register_spec("shlwapi.dll", "StrChrA", Win11TrapKind::StrChrA, true);
        self.register_spec("shlwapi.dll", "StrChrW", Win11TrapKind::StrChrW, true);
        self.register_spec("shlwapi.dll", "StrRChrA", Win11TrapKind::StrRChrA, true);
        self.register_spec("shlwapi.dll", "StrRChrW", Win11TrapKind::StrRChrW, true);

        // Explorer/COM/TEB/rect/string leaf fast-paths.
        for &module in &["kernel32.dll", "kernelbase.dll"] {
            self.register_spec(
                module,
                "InterlockedIncrement",
                Win11TrapKind::InterlockedIncrement,
                true,
            );
            self.register_spec(
                module,
                "InterlockedDecrement",
                Win11TrapKind::InterlockedDecrement,
                true,
            );
            self.register_spec(
                module,
                "InterlockedExchange",
                Win11TrapKind::InterlockedExchange,
                true,
            );
            self.register_spec(
                module,
                "InterlockedCompareExchange",
                Win11TrapKind::InterlockedCompareExchange,
                true,
            );
            self.register_spec(module, "GetLastError", Win11TrapKind::GetLastError, true);
            self.register_spec(module, "SetLastError", Win11TrapKind::SetLastError, true);
            self.register_spec(
                module,
                "GetCurrentThreadId",
                Win11TrapKind::GetCurrentThreadId,
                true,
            );
            self.register_spec(
                module,
                "GetCurrentProcessId",
                Win11TrapKind::GetCurrentProcessId,
                true,
            );
            self.register_spec(module, "TlsGetValue", Win11TrapKind::TlsGetValue, true);
            self.register_spec(module, "TlsSetValue", Win11TrapKind::TlsSetValue, true);
            self.register_spec(module, "lstrcpyA", Win11TrapKind::LstrcpyA, true);
            self.register_spec(module, "lstrcpyW", Win11TrapKind::LstrcpyW, true);
            self.register_spec(module, "lstrcatA", Win11TrapKind::LstrcatA, true);
            self.register_spec(module, "lstrcatW", Win11TrapKind::LstrcatW, true);
        }
        self.register_spec("user32.dll", "SetRectEmpty", Win11TrapKind::SetRectEmpty, true);
        self.register_spec("user32.dll", "SubtractRect", Win11TrapKind::SubtractRect, true);
        self.register_spec("user32.dll", "PtInRect", Win11TrapKind::PtInRect, true);
        self.register_spec("user32.dll", "EqualRect", Win11TrapKind::EqualRect, true);
        self.register_spec("user32.dll", "CopyRect", Win11TrapKind::CopyRect, true);
        self.register_spec("user32.dll", "IsRectEmpty", Win11TrapKind::IsRectEmpty, true);
        self.register_spec("user32.dll", "SetRect", Win11TrapKind::SetRect, true);
        self.register_spec("user32.dll", "OffsetRect", Win11TrapKind::OffsetRect, true);
        self.register_spec("user32.dll", "InflateRect", Win11TrapKind::InflateRect, true);
        self.register_spec("user32.dll", "IntersectRect", Win11TrapKind::IntersectRect, true);
        self.register_spec("user32.dll", "UnionRect", Win11TrapKind::UnionRect, true);
        self.register_spec("user32.dll", "CharNextA", Win11TrapKind::CharNextA, true);
        self.register_spec("user32.dll", "CharNextW", Win11TrapKind::CharNextW, true);
        self.register_spec("user32.dll", "CharPrevA", Win11TrapKind::CharPrevA, true);
        self.register_spec("user32.dll", "CharPrevW", Win11TrapKind::CharPrevW, true);

        // COM GUID, shell32 PIDL, and extended shlwapi leaf helpers.
        self.register_spec("ole32.dll", "IsEqualGUID", Win11TrapKind::IsEqualGUID, true);
        self.register_spec("shlwapi.dll", "IsEqualGUID", Win11TrapKind::IsEqualGUID, true);
        self.register_spec("shell32.dll", "ILGetSize", Win11TrapKind::ILGetSize, true);
        self.register_spec("shell32.dll", "ILFindLastID", Win11TrapKind::ILFindLastID, true);
        self.register_spec("shlwapi.dll", "StrCmpNA", Win11TrapKind::StrCmpNA, true);
        self.register_spec("shlwapi.dll", "StrCmpNW", Win11TrapKind::StrCmpNW, true);
        self.register_spec("shlwapi.dll", "StrCmpNIA", Win11TrapKind::StrCmpNIA, true);
        self.register_spec("shlwapi.dll", "StrCmpNIW", Win11TrapKind::StrCmpNIW, true);
        self.register_spec("shlwapi.dll", "StrStrA", Win11TrapKind::StrStrA, true);
        self.register_spec("shlwapi.dll", "StrStrW", Win11TrapKind::StrStrW, true);
        self.register_spec(
            "shlwapi.dll",
            "PathIsRelativeA",
            Win11TrapKind::PathIsRelativeA,
            true,
        );
        self.register_spec(
            "shlwapi.dll",
            "PathIsRelativeW",
            Win11TrapKind::PathIsRelativeW,
            true,
        );
        self.register_spec(
            "shlwapi.dll",
            "PathIsRootA",
            Win11TrapKind::PathIsRootA,
            true,
        );
        self.register_spec(
            "shlwapi.dll",
            "PathIsRootW",
            Win11TrapKind::PathIsRootW,
            true,
        );
    }

    #[inline]
    pub fn is_active(&self) -> bool {
        self.active_trap_count > 0
    }

    #[inline]
    pub fn active_trap_count(&self) -> usize {
        self.active_trap_count
    }

    pub fn clear_without_restore(&mut self) {
        self.traps_by_va.clear();
        self.active_trap_pas.clear();
        self.min_trap_va = u64::MAX;
        self.max_trap_va = 0;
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
        if self.active_trap_pas.contains(&start_xlat.pa) {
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
        self.active_trap_pas.insert(start_xlat.pa);
        if va < self.min_trap_va {
            self.min_trap_va = va;
        }
        if va > self.max_trap_va {
            self.max_trap_va = va;
        }
        self.active_trap_count += 1;
        true
    }

    fn install_module_traps_parsed<M: GuestPhysMem64 + ?Sized>(
        &mut self,
        phys: &mut M,
        module_name: &str,
        cr3: u64,
        header: &Pe64Header,
        table: &Pe64ExportTable,
    ) -> usize {
        let effective_name = if module_name.is_empty() {
            table.module_name.as_str()
        } else {
            module_name
        };

        let mut installed = 0usize;
        for exp in &table.exports {
            if exp.forwarded || !is_executable_section_rva(header, exp.rva) {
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
        self.install_module_traps_parsed(phys, module_name, cr3, &header, &table)
    }

    /// Discovers loaded PE32+ (`0x020B`) Microsoft modules by probing known NT x64
    /// kernel bases and walking `PsLoadedModuleList`, with a bounded low-RAM fallback
    /// scan (16 MiB max instead of scanning the full 1 GiB physical address space).
    pub fn auto_discover_and_patch(&mut self, mem: &mut dyn GuestPhysMem64, cr3: u64) -> usize {
        let ram_size = mem.size() as u64;
        if cr3 == 0 || ram_size < 0x1000 {
            return 0;
        }

        let mut visited_vas: HashSet<u64> = HashSet::new();
        let mut total_patched = 0usize;
        let mut ps_loaded_list_walked = false;

        // Fast path 1: probe known NT 5.2 / NT 6.x x64 ntoskrnl.exe virtual bases
        // and walk PsLoadedModuleList when exported.
        for &ntos_va in KNOWN_NTOSKRNL_X64_BASES {
            if !is_canonical_va64(ntos_va) {
                continue;
            }
            let Some(header) = parse_pe64_header(mem, cr3, ntos_va) else {
                continue;
            };
            let Some(table) = resolve_pe64_exports(mem, cr3, ntos_va) else {
                continue;
            };
            if canonical_auto_module_name(&table.module_name) != Some("ntoskrnl.exe") {
                continue;
            }
            if visited_vas.insert(ntos_va) {
                total_patched +=
                    self.install_module_traps_parsed(mem, "ntoskrnl.exe", cr3, &header, &table);
            }
            if let Some(loaded) = collect_ps_loaded_modules(mem, cr3, ntos_va) {
                ps_loaded_list_walked = true;
                for (mod_va, canonical_name) in loaded {
                    if !visited_vas.insert(mod_va) {
                        continue;
                    }
                    let Some(mod_header) = parse_pe64_header(mem, cr3, mod_va) else {
                        continue;
                    };
                    let Some(mod_table) = resolve_pe64_exports(mem, cr3, mod_va) else {
                        continue;
                    };
                    total_patched += self.install_module_traps_parsed(
                        mem,
                        canonical_name,
                        cr3,
                        &mod_header,
                        &mod_table,
                    );
                }
                break;
            }
        }

        if ps_loaded_list_walked {
            return total_patched;
        }

        // Bounded fallback: scan at most 16 MiB of physical RAM (4,096 pages).
        let scan_limit = ram_size.min(MAX_AUTO_DISCOVER_FALLBACK_BYTES);
        let mut candidate_vas: Vec<u64> = Vec::new();
        let mut unresolved_pas: HashSet<u64> = HashSet::new();

        let mut pa = 0u64;
        while pa.saturating_add(0x1000) <= scan_limit {
            if let Some(opt_image_base) = probe_pe64_header_phys(mem, pa) {
                let mut resolved_directly = false;
                if opt_image_base != 0
                    && (opt_image_base & 0xFFF) == 0
                    && is_canonical_va64(opt_image_base)
                    && let Some(xlat) =
                        translate_va64(mem, cr3, opt_image_base, TranslateOptions64::default())
                    && xlat.pa == pa
                {
                    candidate_vas.push(opt_image_base);
                    resolved_directly = true;
                }
                if !resolved_directly {
                    unresolved_pas.insert(pa);
                }
            }
            pa += 0x1000;
        }

        if !unresolved_pas.is_empty() {
            candidate_vas.extend(find_vas_for_phys_pages(mem, cr3, &unresolved_pas));
        }

        for va in candidate_vas {
            if !visited_vas.insert(va) {
                continue;
            }
            let Some(header) = parse_pe64_header(mem, cr3, va) else {
                continue;
            };
            let Some(table) = resolve_pe64_exports(mem, cr3, va) else {
                continue;
            };
            let Some(canonical_name) = canonical_auto_module_name(&table.module_name) else {
                continue;
            };
            total_patched +=
                self.install_module_traps_parsed(mem, canonical_name, cr3, &header, &table);
        }

        total_patched
    }

    /// Writes original unpatched bytes for all active traps back into guest physical RAM
    /// without removing trap registrations or telemetry, so snapshots capture clean RAM.
    pub fn unpatch_all_into(&self, mem: &mut dyn GuestPhysMem64) {
        for entry in self.traps_by_va.values() {
            if entry.active {
                mem.write_phys_bytes(entry.pa, &entry.original_bytes);
                mem.note_code_write(entry.pa, entry.original_bytes.len());
            }
        }
    }

    /// Re-applies trap opcodes for all active traps into guest physical RAM after a snapshot save.
    pub fn repatch_all_into(&self, mem: &mut dyn GuestPhysMem64) {
        for entry in self.traps_by_va.values() {
            if entry.active {
                mem.write_phys_bytes(entry.pa, &entry.trap_bytes);
                mem.note_code_write(entry.pa, entry.trap_bytes.len());
            }
        }
    }

    pub fn uninstall_trap<M: GuestPhysMem64 + ?Sized>(&mut self, phys: &mut M, va: u64) -> bool {
        let Some(mut entry) = self.traps_by_va.remove(&va) else {
            return false;
        };
        if entry.active {
            phys.write_phys_bytes(entry.pa, &entry.original_bytes);
            phys.note_code_write(entry.pa, entry.original_bytes.len());
            entry.active = false;
            self.active_trap_pas.remove(&entry.pa);
            self.active_trap_count = self.active_trap_count.saturating_sub(1);
        }
        if self.traps_by_va.is_empty() {
            self.min_trap_va = u64::MAX;
            self.max_trap_va = 0;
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
        if self.traps_by_va.is_empty()
            || rip.saturating_add(1) < self.min_trap_va
            || rip > self.max_trap_va.saturating_add(self.trap_opcode.len() as u64).saturating_add(2)
        {
            return None;
        }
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
                // Alertable waits (such as RtlpTimerThread waiting on an infinite alertable delay)
                // must yield to the guest scheduler and APC delivery so 1-vCPU guests never spin.
                let alertable = ctx.read_arg_u32(0).unwrap_or(1);
                if alertable != 0 {
                    return Hle64Action::Decline;
                }
                let Some(interval_ptr) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if interval_ptr == 0 {
                    return Hle64Action::Decline;
                }
                let Some(interval) = ctx.read_i64(interval_ptr) else {
                    return Hle64Action::Decline;
                };
                if interval == i64::MIN || interval >= 0 {
                    return Hle64Action::Decline;
                }
                let us = interval.unsigned_abs() / 10;
                let capped = us.min(self.max_boot_sleep_ms.saturating_mul(1000));
                ctx.record_saved_us(capped);
                Hle64Action::Return(STATUS_SUCCESS)
            }
            Win11TrapKind::Memcpy => {
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(src) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(count_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if count_u64 == 0 || dst == src {
                    return Hle64Action::Return(dst);
                }
                let Ok(count) = usize::try_from(count_u64) else {
                    return Hle64Action::Decline;
                };
                if count > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let Some(buf) = ctx.read_bytes(src, count) else {
                    return Hle64Action::Decline;
                };
                if !ctx.write_bytes(dst, &buf) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((count / 256) as u64).max(1));
                Hle64Action::Return(dst)
            }
            Win11TrapKind::Memset => {
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(val_u64) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(count_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if count_u64 == 0 {
                    return Hle64Action::Return(dst);
                }
                let Ok(count) = usize::try_from(count_u64) else {
                    return Hle64Action::Decline;
                };
                if count > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let fill = (val_u64 & 0xFF) as u8;
                let buf = vec![fill; count];
                if !ctx.write_bytes(dst, &buf) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((count / 512) as u64).max(1));
                Hle64Action::Return(dst)
            }
            Win11TrapKind::RtlFillMemory => {
                // VOID RtlFillMemory(VOID *Destination, SIZE_T Length, UCHAR Fill)
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(count_u64) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(val_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if count_u64 == 0 {
                    return Hle64Action::ReturnVoid;
                }
                let Ok(count) = usize::try_from(count_u64) else {
                    return Hle64Action::Decline;
                };
                if count > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let fill = (val_u64 & 0xFF) as u8;
                let buf = vec![fill; count];
                if !ctx.write_bytes(dst, &buf) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((count / 512) as u64).max(1));
                Hle64Action::ReturnVoid
            }
            Win11TrapKind::RtlZeroMemory => {
                // VOID RtlZeroMemory(VOID *Destination, SIZE_T Length)
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(count_u64) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if count_u64 == 0 {
                    return Hle64Action::ReturnVoid;
                }
                let Ok(count) = usize::try_from(count_u64) else {
                    return Hle64Action::Decline;
                };
                if count > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let buf = vec![0u8; count];
                if !ctx.write_bytes(dst, &buf) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((count / 512) as u64).max(1));
                Hle64Action::ReturnVoid
            }
            Win11TrapKind::Memcmp => {
                let Some(lhs) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(rhs) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(count_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if count_u64 == 0 || lhs == rhs {
                    return Hle64Action::Return(0);
                }
                let Ok(count) = usize::try_from(count_u64) else {
                    return Hle64Action::Decline;
                };
                if count > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let Some(a) = ctx.read_bytes(lhs, count) else {
                    return Hle64Action::Decline;
                };
                let Some(b) = ctx.read_bytes(rhs, count) else {
                    return Hle64Action::Decline;
                };
                let mut diff = 0i64;
                for (&x, &y) in a.iter().zip(b.iter()) {
                    if x != y {
                        diff = (x as i64) - (y as i64);
                        break;
                    }
                }
                ctx.record_saved_us(((count / 512) as u64).max(1));
                Hle64Action::Return(diff as u64)
            }
            Win11TrapKind::RtlCompareMemory => {
                // SIZE_T RtlCompareMemory(const VOID *Source1, const VOID *Source2, SIZE_T Length)
                let Some(lhs) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(rhs) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(count_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if count_u64 == 0 {
                    return Hle64Action::Return(0);
                }
                let Ok(count) = usize::try_from(count_u64) else {
                    return Hle64Action::Decline;
                };
                if count > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let Some(a) = ctx.read_bytes(lhs, count) else {
                    return Hle64Action::Decline;
                };
                let Some(b) = ctx.read_bytes(rhs, count) else {
                    return Hle64Action::Decline;
                };
                let matched = a
                    .iter()
                    .zip(b.iter())
                    .take_while(|&(&x, &y)| x == y)
                    .count();
                ctx.record_saved_us(((count / 512) as u64).max(1));
                Hle64Action::Return(matched as u64)
            }
            Win11TrapKind::Strlen => {
                let Some(ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(len) = ctx.scan_strlen(ptr, MAX_STRING_SCAN_LEN) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(((len / 256) as u64).max(1));
                Hle64Action::Return(len as u64)
            }
            Win11TrapKind::Wcslen => {
                let Some(ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(len) = ctx.scan_wcslen(ptr, MAX_STRING_SCAN_LEN) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(((len / 128) as u64).max(1));
                Hle64Action::Return(len as u64)
            }
            Win11TrapKind::RtlComputeCrc32 => {
                // ULONG RtlComputeCrc32(ULONG PartialCrc, const VOID *Buffer, ULONG Length)
                let Some(partial_crc) = ctx.read_arg_u32(0) else {
                    return Hle64Action::Decline;
                };
                let Some(buf_va) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(len_u32) = ctx.read_arg_u32(2) else {
                    return Hle64Action::Decline;
                };
                let len = len_u32 as usize;
                if len == 0 {
                    return Hle64Action::Return(partial_crc as u64);
                }
                if len > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let Some(data) = ctx.read_bytes(buf_va, len) else {
                    return Hle64Action::Decline;
                };
                let crc = rtl_compute_crc32(partial_crc, &data);
                ctx.record_saved_us(((len / 128) as u64).max(2));
                Hle64Action::Return(crc as u64)
            }
            Win11TrapKind::GetTickCount => {
                self.tick_count_ms = self.tick_count_ms.wrapping_add(self.tick_step_ms);
                ctx.record_saved_us(1);
                Hle64Action::Return((self.tick_count_ms as u32) as u64)
            }
            Win11TrapKind::GetTickCount64 => {
                self.tick_count_ms = self.tick_count_ms.wrapping_add(self.tick_step_ms);
                ctx.record_saved_us(1);
                Hle64Action::Return(self.tick_count_ms)
            }
            Win11TrapKind::QueryPerformanceFrequency => {
                let Some(freq_ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if freq_ptr == 0 || !ctx.write_u64(freq_ptr, self.qpc_frequency_hz) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::SystemParametersInfo => {
                // Report animation/fade SPI_GET* queries as enabled (1) and SPI_GETMENUSHOWDELAY
                // (0x006A) as 25 ms so menus animate smoothly. Leave SPI_GETDROPSHADOW (0x1024) alone.
                let Some(action) = ctx.read_arg_u32(0) else {
                    return Hle64Action::Decline;
                };
                let value = match action {
                    0x1002 | 0x1004 | 0x1006 | 0x1012 | 0x1014 | 0x1016 | 0x1018 | 0x1042 => 1u32,
                    0x006A => 0u32,
                    _ => return Hle64Action::Decline,
                };
                let Some(pv_param) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if pv_param == 0 || !ctx.write_bytes(pv_param, &value.to_le_bytes()) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(10);
                Hle64Action::Return(1)
            }
            Win11TrapKind::AnimateWindow => {
                let dw_time = ctx.cpu.get_reg(Reg64::Rdx);
                if dw_time == 0 || dw_time > 40 {
                    ctx.cpu.set_reg(Reg64::Rdx, 32);
                }
                Hle64Action::Decline
            }
            Win11TrapKind::SetLayeredWindowAttributes => {
                // Preserve LWA_ALPHA values untouched and let guest user32 handle translucency.
                Hle64Action::Decline
            }
            Win11TrapKind::SetTimer => {
                let u_elapse = ctx.cpu.get_reg(Reg64::R8) as u32;
                if (10..=25).contains(&u_elapse) {
                    ctx.cpu.set_reg(Reg64::R8, 4);
                }
                Hle64Action::Decline
            }
            Win11TrapKind::DwmFlush => {
                ctx.record_saved_us(1000);
                Hle64Action::Return(STATUS_SUCCESS)
            }
            Win11TrapKind::GdiFlush => {
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::AlphaBlend => {
                let w_dest = ctx.read_arg_u32(3);
                let h_dest = ctx.read_arg_u32(4);
                if w_dest == Some(0) || h_dest == Some(0) {
                    ctx.record_saved_us(5);
                    return Hle64Action::Return(1);
                }
                if let Some(ftn) = ctx.read_arg_u32(10) {
                    let src_const_alpha = (ftn >> 16) & 0xFF;
                    let alpha_format = (ftn >> 24) & 0xFF;
                    if src_const_alpha == 0 && alpha_format == 0 {
                        ctx.record_saved_us(5);
                        return Hle64Action::Return(1);
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::TransparentBlt => {
                let w_dest = ctx.read_arg_u32(3);
                let h_dest = ctx.read_arg_u32(4);
                if w_dest == Some(0) || h_dest == Some(0) {
                    ctx.record_saved_us(5);
                    return Hle64Action::Return(1);
                }
                Hle64Action::Decline
            }
            Win11TrapKind::GradientFill => {
                let n_vertex = ctx.read_arg_u32(2);
                let n_mesh = ctx.read_arg_u32(4);
                if n_vertex == Some(0) || n_mesh == Some(0) {
                    ctx.record_saved_us(5);
                    return Hle64Action::Return(1);
                }
                Hle64Action::Decline
            }
            Win11TrapKind::EngSetPointerShape => {
                let pso_mask = ctx.read_arg(1).unwrap_or(0);
                let pso_color = ctx.read_arg(2).unwrap_or(0);
                let x = ctx.read_arg_u32(6).unwrap_or(0) as i32;
                let y = ctx.read_arg_u32(7).unwrap_or(0) as i32;
                if pso_mask == 0 && pso_color == 0 {
                    self.cursor64.visible = false;
                } else {
                    self.cursor64.visible = x != -1;
                    if x != -1 {
                        self.cursor64.x = x;
                        self.cursor64.y = y;
                    }
                }
                self.cursor64.shape_serial = self.cursor64.shape_serial.wrapping_add(1);
                ctx.record_saved_us(25);
                Hle64Action::Return(SPS64_ACCEPT_NOEXCLUDE)
            }
            Win11TrapKind::EngMovePointer => {
                let x = ctx.read_arg_u32(1).unwrap_or(0) as i32;
                let y = ctx.read_arg_u32(2).unwrap_or(0) as i32;
                if x == -1 {
                    self.cursor64.visible = false;
                } else {
                    self.cursor64.visible = true;
                    self.cursor64.x = x;
                    self.cursor64.y = y;
                }
                self.cursor64.move_count = self.cursor64.move_count.wrapping_add(1);
                ctx.record_saved_us(12);
                Hle64Action::Return(0)
            }
            Win11TrapKind::InterlockedIncrement => {
                let Some(ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if ptr == 0 {
                    return Hle64Action::Decline;
                }
                let Some(old) = ctx.read_u32(ptr) else {
                    return Hle64Action::Decline;
                };
                let new_val = (old as i32).wrapping_add(1) as u32;
                if !ctx.write_u32(ptr, new_val) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(new_val as u64)
            }
            Win11TrapKind::InterlockedDecrement => {
                let Some(ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if ptr == 0 {
                    return Hle64Action::Decline;
                }
                let Some(old) = ctx.read_u32(ptr) else {
                    return Hle64Action::Decline;
                };
                let new_val = (old as i32).wrapping_sub(1) as u32;
                if !ctx.write_u32(ptr, new_val) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(new_val as u64)
            }
            Win11TrapKind::InterlockedExchange => {
                let Some(target) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(val) = ctx.read_arg_u32(1) else {
                    return Hle64Action::Decline;
                };
                if target == 0 {
                    return Hle64Action::Decline;
                }
                let Some(old) = ctx.read_u32(target) else {
                    return Hle64Action::Decline;
                };
                if !ctx.write_u32(target, val) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(old as u64)
            }
            Win11TrapKind::InterlockedCompareExchange => {
                let Some(dest) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(exchange) = ctx.read_arg_u32(1) else {
                    return Hle64Action::Decline;
                };
                let Some(comperand) = ctx.read_arg_u32(2) else {
                    return Hle64Action::Decline;
                };
                if dest == 0 {
                    return Hle64Action::Decline;
                }
                let Some(old) = ctx.read_u32(dest) else {
                    return Hle64Action::Decline;
                };
                if old == comperand && !ctx.write_u32(dest, exchange) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(old as u64)
            }
            Win11TrapKind::GetLastError => {
                let gs = ctx.cpu.get_gs_base();
                if gs == 0 {
                    return Hle64Action::Decline;
                }
                let Some(val) = ctx.read_u32(gs.wrapping_add(TEB64_LAST_ERROR_OFF)) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(val as u64)
            }
            Win11TrapKind::SetLastError => {
                let gs = ctx.cpu.get_gs_base();
                if gs == 0 {
                    return Hle64Action::Decline;
                }
                let Some(err) = ctx.read_arg_u32(0) else {
                    return Hle64Action::Decline;
                };
                if !ctx.write_u32(gs.wrapping_add(TEB64_LAST_ERROR_OFF), err) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::ReturnVoid
            }
            Win11TrapKind::GetCurrentThreadId => {
                let gs = ctx.cpu.get_gs_base();
                if gs == 0 {
                    return Hle64Action::Decline;
                }
                let Some(val) = ctx.read_u32(gs.wrapping_add(TEB64_THREAD_ID_OFF)) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(val as u64)
            }
            Win11TrapKind::GetCurrentProcessId => {
                let gs = ctx.cpu.get_gs_base();
                if gs == 0 {
                    return Hle64Action::Decline;
                }
                let Some(val) = ctx.read_u32(gs.wrapping_add(TEB64_PROCESS_ID_OFF)) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(val as u64)
            }
            Win11TrapKind::TlsGetValue => {
                let gs = ctx.cpu.get_gs_base();
                let Some(idx) = ctx.read_arg_u32(0) else {
                    return Hle64Action::Decline;
                };
                if gs == 0 || idx >= TEB_TLS_SLOT_COUNT {
                    return Hle64Action::Decline;
                }
                let slot_va = gs.wrapping_add(TEB64_TLS_SLOTS_OFF + (idx as u64) * 8);
                let err_va = gs.wrapping_add(TEB64_LAST_ERROR_OFF);
                let Some(val) = ctx.read_u64(slot_va) else {
                    return Hle64Action::Decline;
                };
                if !ctx.write_u32(err_va, 0) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(val)
            }
            Win11TrapKind::TlsSetValue => {
                let gs = ctx.cpu.get_gs_base();
                let Some(idx) = ctx.read_arg_u32(0) else {
                    return Hle64Action::Decline;
                };
                let Some(val) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if gs == 0 || idx >= TEB_TLS_SLOT_COUNT {
                    return Hle64Action::Decline;
                }
                let slot_va = gs.wrapping_add(TEB64_TLS_SLOTS_OFF + (idx as u64) * 8);
                if !ctx.write_u64(slot_va, val) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::SetRectEmpty => {
                let Some(lprc) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if lprc == 0 {
                    return Hle64Action::Return(0);
                }
                if !ctx.write_bytes(lprc, &[0u8; 16]) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::LstrcpyA | Win11TrapKind::LstrcpyW => {
                let wide = kind == Win11TrapKind::LstrcpyW;
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(src) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if dst == 0 || src == 0 {
                    return Hle64Action::Decline;
                }
                let Some(bytes) = ctx.read_zstr_bytes(src, wide, MAX_STR_COPY_UNITS) else {
                    return Hle64Action::Decline;
                };
                if !ctx.write_bytes(dst, &bytes) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((bytes.len() / 64) as u64).max(1));
                Hle64Action::Return(dst)
            }
            Win11TrapKind::LstrcatA | Win11TrapKind::LstrcatW => {
                let wide = kind == Win11TrapKind::LstrcatW;
                let unit = if wide { 2u64 } else { 1u64 };
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(src) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if dst == 0 || src == 0 {
                    return Hle64Action::Decline;
                }
                let dst_units = if wide {
                    ctx.scan_wcslen(dst, MAX_STR_COPY_UNITS)
                } else {
                    ctx.scan_strlen(dst, MAX_STR_COPY_UNITS)
                };
                let Some(dst_units) = dst_units else {
                    return Hle64Action::Decline;
                };
                let Some(src_bytes) = ctx.read_zstr_bytes(src, wide, MAX_STR_COPY_UNITS) else {
                    return Hle64Action::Decline;
                };
                let append_va = dst.wrapping_add((dst_units as u64) * unit);
                if !ctx.write_bytes(append_va, &src_bytes) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((src_bytes.len() / 64) as u64).max(1));
                Hle64Action::Return(dst)
            }
            Win11TrapKind::StrCmpA
            | Win11TrapKind::StrCmpIA
            | Win11TrapKind::StrCmpW
            | Win11TrapKind::StrCmpIW => {
                let wide = matches!(kind, Win11TrapKind::StrCmpW | Win11TrapKind::StrCmpIW);
                let ignore_case =
                    matches!(kind, Win11TrapKind::StrCmpIA | Win11TrapKind::StrCmpIW);
                let Some(s1) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(s2) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if s1 == 0 && s2 == 0 {
                    return Hle64Action::Return(0);
                }
                if s1 == 0 {
                    return Hle64Action::Return((-1i32) as u64);
                }
                if s2 == 0 {
                    return Hle64Action::Return(1);
                }
                const MAX_CMP_CHARS: usize = 4096;
                let Some(a) = ctx.read_zstr_bytes(s1, wide, MAX_CMP_CHARS) else {
                    return Hle64Action::Decline;
                };
                let Some(b) = ctx.read_zstr_bytes(s2, wide, MAX_CMP_CHARS) else {
                    return Hle64Action::Decline;
                };
                let unit = if wide { 2 } else { 1 };
                let a_len = a.len() / unit - 1;
                let b_len = b.len() / unit - 1;
                let mut a_ascii = Vec::with_capacity(a_len);
                for i in 0..a_len {
                    let v = if wide {
                        u16::from_le_bytes([a[i * 2], a[i * 2 + 1]])
                    } else {
                        a[i] as u16
                    };
                    if v >= 0x80 {
                        return Hle64Action::Decline;
                    }
                    a_ascii.push(v as u8);
                }
                let mut b_ascii = Vec::with_capacity(b_len);
                for i in 0..b_len {
                    let v = if wide {
                        u16::from_le_bytes([b[i * 2], b[i * 2 + 1]])
                    } else {
                        b[i] as u16
                    };
                    if v >= 0x80 {
                        return Hle64Action::Decline;
                    }
                    b_ascii.push(v as u8);
                }
                let cmp = if ignore_case {
                    a_ascii
                        .iter()
                        .map(|c| c.to_ascii_lowercase())
                        .cmp(b_ascii.iter().map(|c| c.to_ascii_lowercase()))
                } else {
                    a_ascii.iter().cmp(b_ascii.iter())
                };
                let res: i32 = match cmp {
                    std::cmp::Ordering::Less => -1,
                    std::cmp::Ordering::Equal => 0,
                    std::cmp::Ordering::Greater => 1,
                };
                ctx.record_saved_us(((a_len + b_len) as u64 / 32).max(1));
                Hle64Action::Return(res as u32 as u64)
            }
            Win11TrapKind::StrCpyNA | Win11TrapKind::StrCpyNW => {
                let wide = kind == Win11TrapKind::StrCpyNW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(src) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(max_len_u32) = ctx.read_arg_u32(2) else {
                    return Hle64Action::Decline;
                };
                let max_len = max_len_u32 as i32;
                if dst == 0 || src == 0 || max_len <= 0 {
                    return Hle64Action::Decline;
                }
                let limit = max_len as usize;
                if limit.saturating_mul(unit) > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let copy_max = limit - 1;
                let mut bytes = Vec::with_capacity(limit * unit);
                let mut copied = 0usize;
                while copied < copy_max {
                    let Some(ch) = ctx.read_bytes(src.wrapping_add((copied * unit) as u64), unit)
                    else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&ch);
                    copied += 1;
                }
                bytes.extend_from_slice(&[0u8; 2][..unit]);
                if !ctx.write_bytes(dst, &bytes) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((copied / 32) as u64).max(1));
                Hle64Action::Return(dst)
            }
            Win11TrapKind::PathFindFileNameA | Win11TrapKind::PathFindFileNameW => {
                let wide = kind == Win11TrapKind::PathFindFileNameW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(path) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if path == 0 {
                    return Hle64Action::Decline;
                }
                const MAX_PATH_SCAN_UNITS: usize = 4096;
                let mut last_idx = 0usize;
                let mut pending_sep = false;
                for i in 0..MAX_PATH_SCAN_UNITS {
                    let Some(ch) = ctx.read_bytes(path.wrapping_add((i * unit) as u64), unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(path.wrapping_add((last_idx * unit) as u64));
                    }
                    if pending_sep {
                        last_idx = i;
                        pending_sep = false;
                    }
                    if val == b'\\' as u16 || val == b'/' as u16 || val == b':' as u16 {
                        pending_sep = true;
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::PathFindExtensionA | Win11TrapKind::PathFindExtensionW => {
                let wide = kind == Win11TrapKind::PathFindExtensionW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(path) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if path == 0 {
                    return Hle64Action::Decline;
                }
                const MAX_PATH_SCAN_UNITS: usize = 4096;
                let mut dot_idx: Option<usize> = None;
                for i in 0..MAX_PATH_SCAN_UNITS {
                    let Some(ch) = ctx.read_bytes(path.wrapping_add((i * unit) as u64), unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        let out_idx = dot_idx.unwrap_or(i);
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(path.wrapping_add((out_idx * unit) as u64));
                    }
                    if val == b'.' as u16 {
                        dot_idx = Some(i);
                    } else if val == b'\\' as u16 || val == b'/' as u16 || val == b' ' as u16 {
                        dot_idx = None;
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::StrChrA | Win11TrapKind::StrChrW => {
                let wide = kind == Win11TrapKind::StrChrW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(start) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(needle_raw) = ctx.read_arg_u32(1) else {
                    return Hle64Action::Decline;
                };
                if start == 0 {
                    return Hle64Action::Decline;
                }
                let needle = if wide {
                    (needle_raw & 0xFFFF) as u16
                } else {
                    (needle_raw & 0xFF) as u16
                };
                for i in 0..MAX_STR_COPY_UNITS {
                    let cur = start.wrapping_add((i * unit) as u64);
                    let Some(ch) = ctx.read_bytes(cur, unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == needle {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(cur);
                    }
                    if val == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(0);
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::StrRChrA | Win11TrapKind::StrRChrW => {
                let wide = kind == Win11TrapKind::StrRChrW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(start) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(end) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(needle_raw) = ctx.read_arg_u32(2) else {
                    return Hle64Action::Decline;
                };
                if start == 0 {
                    return Hle64Action::Decline;
                }
                let needle = if wide {
                    (needle_raw & 0xFFFF) as u16
                } else {
                    (needle_raw & 0xFF) as u16
                };
                let max_units = if end != 0 {
                    if end < start {
                        return Hle64Action::Decline;
                    }
                    let byte_diff = end - start;
                    if (byte_diff % (unit as u64)) != 0 {
                        return Hle64Action::Decline;
                    }
                    let units = (byte_diff / (unit as u64)) as usize;
                    if units > MAX_STR_COPY_UNITS {
                        return Hle64Action::Decline;
                    }
                    units
                } else {
                    MAX_STR_COPY_UNITS
                };
                let mut last_hit = 0u64;
                for i in 0..max_units {
                    let cur = start.wrapping_add((i * unit) as u64);
                    let Some(ch) = ctx.read_bytes(cur, unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(last_hit);
                    }
                    if val == needle {
                        last_hit = cur;
                    }
                }
                if end != 0 {
                    ctx.record_saved_us(1);
                    return Hle64Action::Return(last_hit);
                }
                Hle64Action::Decline
            }
            Win11TrapKind::Strcmp | Win11TrapKind::Wcscmp => {
                let wide = kind == Win11TrapKind::Wcscmp;
                let unit = if wide { 2usize } else { 1usize };
                let Some(s1) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(s2) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if s1 == 0 || s2 == 0 {
                    return Hle64Action::Decline;
                }
                for i in 0..MAX_STR_COPY_UNITS {
                    let off = (i * unit) as u64;
                    let Some(c1) = ctx.read_bytes(s1.wrapping_add(off), unit) else {
                        return Hle64Action::Decline;
                    };
                    let Some(c2) = ctx.read_bytes(s2.wrapping_add(off), unit) else {
                        return Hle64Action::Decline;
                    };
                    let v1 = if wide {
                        u16::from_le_bytes([c1[0], c1[1]])
                    } else {
                        c1[0] as u16
                    };
                    let v2 = if wide {
                        u16::from_le_bytes([c2[0], c2[1]])
                    } else {
                        c2[0] as u16
                    };
                    if v1 != v2 {
                        let res: i32 = if v1 < v2 { -1 } else { 1 };
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(res as u32 as u64);
                    }
                    if v1 == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(0);
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::Memchr => {
                let Some(ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(ch_u32) = ctx.read_arg_u32(1) else {
                    return Hle64Action::Decline;
                };
                let Some(len_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                let len = len_u64 as usize;
                if len == 0 {
                    return Hle64Action::Return(0);
                }
                if ptr == 0 || len > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let Some(buf) = ctx.read_bytes(ptr, len) else {
                    return Hle64Action::Decline;
                };
                let ch = (ch_u32 & 0xFF) as u8;
                let res = buf
                    .iter()
                    .position(|&b| b == ch)
                    .map(|idx| ptr.wrapping_add(idx as u64))
                    .unwrap_or(0);
                ctx.record_saved_us(((len / 128) as u64).max(1));
                Hle64Action::Return(res)
            }
            Win11TrapKind::RtlEqualMemory => {
                let Some(s1) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(s2) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(len_u64) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                let len = len_u64 as usize;
                if len == 0 {
                    return Hle64Action::Return(1);
                }
                if s1 == 0 || s2 == 0 || len > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let Some(a) = ctx.read_bytes(s1, len) else {
                    return Hle64Action::Decline;
                };
                let Some(b) = ctx.read_bytes(s2, len) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(((len / 128) as u64).max(1));
                Hle64Action::Return(if a == b { 1 } else { 0 })
            }
            Win11TrapKind::RtlFillMemoryUlong => {
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(len_u64) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(pattern) = ctx.read_arg_u32(2) else {
                    return Hle64Action::Decline;
                };
                let fill_len = (len_u64 as usize) & !3;
                if fill_len == 0 {
                    return Hle64Action::ReturnVoid;
                }
                if dst == 0 || fill_len > MAX_BULK_OP_BYTES {
                    return Hle64Action::Decline;
                }
                let pat = pattern.to_le_bytes();
                let mut buf = Vec::with_capacity(fill_len);
                for _ in 0..(fill_len / 4) {
                    buf.extend_from_slice(&pat);
                }
                if !ctx.write_bytes(dst, &buf) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(((fill_len / 128) as u64).max(1));
                Hle64Action::ReturnVoid
            }
            Win11TrapKind::IsEqualGUID => {
                let Some(g1) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(g2) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if g1 == 0 || g2 == 0 {
                    return Hle64Action::Decline;
                }
                let Some(a) = ctx.read_bytes(g1, 16) else {
                    return Hle64Action::Decline;
                };
                let Some(b) = ctx.read_bytes(g2, 16) else {
                    return Hle64Action::Decline;
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(if a == b { 1 } else { 0 })
            }
            Win11TrapKind::ILGetSize => {
                const MAX_PIDL_BYTES: usize = 65_536;
                let Some(pidl) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if pidl == 0 {
                    return Hle64Action::Return(0);
                }
                let mut offset = 0usize;
                loop {
                    let Some(cb_bytes) = ctx.read_bytes(pidl.wrapping_add(offset as u64), 2) else {
                        return Hle64Action::Decline;
                    };
                    let cb = u16::from_le_bytes([cb_bytes[0], cb_bytes[1]]) as usize;
                    if cb == 0 {
                        let Some(total) = offset.checked_add(2) else {
                            return Hle64Action::Decline;
                        };
                        if total > MAX_PIDL_BYTES {
                            return Hle64Action::Decline;
                        }
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(total as u64);
                    }
                    if cb < 2 {
                        return Hle64Action::Decline;
                    }
                    let Some(next) = offset.checked_add(cb) else {
                        return Hle64Action::Decline;
                    };
                    let Some(end) = next.checked_add(2) else {
                        return Hle64Action::Decline;
                    };
                    if end > MAX_PIDL_BYTES {
                        return Hle64Action::Decline;
                    }
                    offset = next;
                }
            }
            Win11TrapKind::ILFindLastID => {
                const MAX_PIDL_BYTES: usize = 65_536;
                let Some(pidl) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if pidl == 0 {
                    return Hle64Action::Return(0);
                }
                let mut offset = 0usize;
                let mut last_offset = 0usize;
                loop {
                    let Some(cb_bytes) = ctx.read_bytes(pidl.wrapping_add(offset as u64), 2) else {
                        return Hle64Action::Decline;
                    };
                    let cb = u16::from_le_bytes([cb_bytes[0], cb_bytes[1]]) as usize;
                    if cb == 0 {
                        let Some(end) = offset.checked_add(2) else {
                            return Hle64Action::Decline;
                        };
                        if end > MAX_PIDL_BYTES {
                            return Hle64Action::Decline;
                        }
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(pidl.wrapping_add(last_offset as u64));
                    }
                    if cb < 2 {
                        return Hle64Action::Decline;
                    }
                    let Some(next) = offset.checked_add(cb) else {
                        return Hle64Action::Decline;
                    };
                    let Some(end) = next.checked_add(2) else {
                        return Hle64Action::Decline;
                    };
                    if end > MAX_PIDL_BYTES {
                        return Hle64Action::Decline;
                    }
                    last_offset = offset;
                    offset = next;
                }
            }
            Win11TrapKind::RtlInitUnicodeString | Win11TrapKind::RtlInitAnsiString => {
                let wide = kind == Win11TrapKind::RtlInitUnicodeString;
                let Some(dest) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(source) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if dest == 0 {
                    return Hle64Action::Decline;
                }
                if source == 0 {
                    if !ctx.write_bytes(dest, &[0u8; 16]) {
                        return Hle64Action::Decline;
                    }
                    ctx.record_saved_us(1);
                    return Hle64Action::ReturnVoid;
                }
                let unit = if wide { 2usize } else { 1usize };
                let max_units = if wide { 0xFFFC / 2 } else { 0xFFFE };
                for i in 0..=max_units {
                    let Some(ch) = ctx.read_bytes(source.wrapping_add((i * unit) as u64), unit)
                    else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        let len_bytes = (i * unit) as u16;
                        let max_len_bytes = len_bytes.wrapping_add(unit as u16);
                        let mut out = [0u8; 16];
                        out[0..2].copy_from_slice(&len_bytes.to_le_bytes());
                        out[2..4].copy_from_slice(&max_len_bytes.to_le_bytes());
                        // Bytes 4..8 are zero alignment padding on x64.
                        out[8..16].copy_from_slice(&source.to_le_bytes());
                        if !ctx.write_bytes(dest, &out) {
                            return Hle64Action::Decline;
                        }
                        ctx.record_saved_us(1);
                        return Hle64Action::ReturnVoid;
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::PtInRect => {
                let Some(rc_ptr) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(pt_raw) = ctx.read_arg(1) else { return Hle64Action::Decline };
                if rc_ptr == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b) = ctx.read_bytes(rc_ptr, 16) else { return Hle64Action::Decline };
                let l = i32::from_le_bytes([b[0], b[1], b[2], b[3]]);
                let t = i32::from_le_bytes([b[4], b[5], b[6], b[7]]);
                let r = i32::from_le_bytes([b[8], b[9], b[10], b[11]]);
                let bt = i32::from_le_bytes([b[12], b[13], b[14], b[15]]);
                let x = pt_raw as u32 as i32;
                let y = (pt_raw >> 32) as u32 as i32;
                ctx.record_saved_us(1);
                Hle64Action::Return(u64::from(x >= l && x < r && y >= t && y < bt))
            }
            Win11TrapKind::EqualRect => {
                let Some(a) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(b) = ctx.read_arg(1) else { return Hle64Action::Decline };
                if a == 0 || b == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(ba) = ctx.read_bytes(a, 16) else { return Hle64Action::Decline };
                let Some(bb) = ctx.read_bytes(b, 16) else { return Hle64Action::Decline };
                ctx.record_saved_us(1);
                Hle64Action::Return(u64::from(ba == bb))
            }
            Win11TrapKind::CopyRect => {
                let Some(dst) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(src) = ctx.read_arg(1) else { return Hle64Action::Decline };
                if dst == 0 || src == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b) = ctx.read_bytes(src, 16) else { return Hle64Action::Decline };
                if !ctx.write_bytes(dst, &b) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::IsRectEmpty => {
                let Some(rc_ptr) = ctx.read_arg(0) else { return Hle64Action::Decline };
                if rc_ptr == 0 {
                    return Hle64Action::Return(1);
                }
                let Some(b) = ctx.read_bytes(rc_ptr, 16) else { return Hle64Action::Decline };
                let l = i32::from_le_bytes([b[0], b[1], b[2], b[3]]);
                let t = i32::from_le_bytes([b[4], b[5], b[6], b[7]]);
                let r = i32::from_le_bytes([b[8], b[9], b[10], b[11]]);
                let bt = i32::from_le_bytes([b[12], b[13], b[14], b[15]]);
                ctx.record_saved_us(1);
                Hle64Action::Return(u64::from(l >= r || t >= bt))
            }
            Win11TrapKind::SetRect => {
                let Some(dst) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(l) = ctx.read_arg(1) else { return Hle64Action::Decline };
                let Some(t) = ctx.read_arg(2) else { return Hle64Action::Decline };
                let Some(r) = ctx.read_arg(3) else { return Hle64Action::Decline };
                let Some(bt) = ctx.read_arg(4) else { return Hle64Action::Decline };
                if dst == 0 {
                    return Hle64Action::Return(0);
                }
                let mut out = [0u8; 16];
                out[0..4].copy_from_slice(&(l as u32).to_le_bytes());
                out[4..8].copy_from_slice(&(t as u32).to_le_bytes());
                out[8..12].copy_from_slice(&(r as u32).to_le_bytes());
                out[12..16].copy_from_slice(&(bt as u32).to_le_bytes());
                if !ctx.write_bytes(dst, &out) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::OffsetRect => {
                let Some(dst) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(dx_raw) = ctx.read_arg(1) else { return Hle64Action::Decline };
                let Some(dy_raw) = ctx.read_arg(2) else { return Hle64Action::Decline };
                if dst == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b) = ctx.read_bytes(dst, 16) else { return Hle64Action::Decline };
                let dx = dx_raw as u32 as i32;
                let dy = dy_raw as u32 as i32;
                let mut out = [0u8; 16];
                out[0..4].copy_from_slice(&i32::from_le_bytes([b[0], b[1], b[2], b[3]]).wrapping_add(dx).to_le_bytes());
                out[4..8].copy_from_slice(&i32::from_le_bytes([b[4], b[5], b[6], b[7]]).wrapping_add(dy).to_le_bytes());
                out[8..12].copy_from_slice(&i32::from_le_bytes([b[8], b[9], b[10], b[11]]).wrapping_add(dx).to_le_bytes());
                out[12..16].copy_from_slice(&i32::from_le_bytes([b[12], b[13], b[14], b[15]]).wrapping_add(dy).to_le_bytes());
                if !ctx.write_bytes(dst, &out) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::InflateRect => {
                let Some(dst) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(dx_raw) = ctx.read_arg(1) else { return Hle64Action::Decline };
                let Some(dy_raw) = ctx.read_arg(2) else { return Hle64Action::Decline };
                if dst == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b) = ctx.read_bytes(dst, 16) else { return Hle64Action::Decline };
                let dx = dx_raw as u32 as i32;
                let dy = dy_raw as u32 as i32;
                let mut out = [0u8; 16];
                out[0..4].copy_from_slice(&i32::from_le_bytes([b[0], b[1], b[2], b[3]]).wrapping_sub(dx).to_le_bytes());
                out[4..8].copy_from_slice(&i32::from_le_bytes([b[4], b[5], b[6], b[7]]).wrapping_sub(dy).to_le_bytes());
                out[8..12].copy_from_slice(&i32::from_le_bytes([b[8], b[9], b[10], b[11]]).wrapping_add(dx).to_le_bytes());
                out[12..16].copy_from_slice(&i32::from_le_bytes([b[12], b[13], b[14], b[15]]).wrapping_add(dy).to_le_bytes());
                if !ctx.write_bytes(dst, &out) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(1)
            }
            Win11TrapKind::IntersectRect => {
                let Some(dst) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(s1) = ctx.read_arg(1) else { return Hle64Action::Decline };
                let Some(s2) = ctx.read_arg(2) else { return Hle64Action::Decline };
                if dst == 0 || s1 == 0 || s2 == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b1) = ctx.read_bytes(s1, 16) else { return Hle64Action::Decline };
                let Some(b2) = ctx.read_bytes(s2, 16) else { return Hle64Action::Decline };
                let read_r = |b: &[u8]| [
                    i32::from_le_bytes([b[0], b[1], b[2], b[3]]),
                    i32::from_le_bytes([b[4], b[5], b[6], b[7]]),
                    i32::from_le_bytes([b[8], b[9], b[10], b[11]]),
                    i32::from_le_bytes([b[12], b[13], b[14], b[15]]),
                ];
                let r1 = read_r(&b1);
                let r2 = read_r(&b2);
                let inter = [r1[0].max(r2[0]), r1[1].max(r2[1]), r1[2].min(r2[2]), r1[3].min(r2[3])];
                let non_empty = inter[0] < inter[2] && inter[1] < inter[3];
                let out_r = if non_empty { inter } else { [0, 0, 0, 0] };
                let mut out = [0u8; 16];
                for i in 0..4 {
                    out[i * 4..i * 4 + 4].copy_from_slice(&out_r[i].to_le_bytes());
                }
                if !ctx.write_bytes(dst, &out) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(u64::from(non_empty))
            }
            Win11TrapKind::UnionRect => {
                let Some(dst) = ctx.read_arg(0) else { return Hle64Action::Decline };
                let Some(s1) = ctx.read_arg(1) else { return Hle64Action::Decline };
                let Some(s2) = ctx.read_arg(2) else { return Hle64Action::Decline };
                if dst == 0 || s1 == 0 || s2 == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b1) = ctx.read_bytes(s1, 16) else { return Hle64Action::Decline };
                let Some(b2) = ctx.read_bytes(s2, 16) else { return Hle64Action::Decline };
                let read_r = |b: &[u8]| [
                    i32::from_le_bytes([b[0], b[1], b[2], b[3]]),
                    i32::from_le_bytes([b[4], b[5], b[6], b[7]]),
                    i32::from_le_bytes([b[8], b[9], b[10], b[11]]),
                    i32::from_le_bytes([b[12], b[13], b[14], b[15]]),
                ];
                let r1 = read_r(&b1);
                let r2 = read_r(&b2);
                let e1 = r1[0] >= r1[2] || r1[1] >= r1[3];
                let e2 = r2[0] >= r2[2] || r2[1] >= r2[3];
                let (out_r, non_empty) = match (e1, e2) {
                    (true, true) => ([0, 0, 0, 0], false),
                    (true, false) => (r2, true),
                    (false, true) => (r1, true),
                    (false, false) => (
                        [r1[0].min(r2[0]), r1[1].min(r2[1]), r1[2].max(r2[2]), r1[3].max(r2[3])],
                        true,
                    ),
                };
                let mut out = [0u8; 16];
                for i in 0..4 {
                    out[i * 4..i * 4 + 4].copy_from_slice(&out_r[i].to_le_bytes());
                }
                if !ctx.write_bytes(dst, &out) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(u64::from(non_empty))
            }
            Win11TrapKind::SubtractRect => {
                let Some(dst) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(src1) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let Some(src2) = ctx.read_arg(2) else {
                    return Hle64Action::Decline;
                };
                if dst == 0 || src1 == 0 || src2 == 0 {
                    return Hle64Action::Return(0);
                }
                let Some(b1) = ctx.read_bytes(src1, 16) else {
                    return Hle64Action::Decline;
                };
                let Some(b2) = ctx.read_bytes(src2, 16) else {
                    return Hle64Action::Decline;
                };
                let read_r = |b: &[u8]| -> [i32; 4] {
                    [
                        i32::from_le_bytes([b[0], b[1], b[2], b[3]]),
                        i32::from_le_bytes([b[4], b[5], b[6], b[7]]),
                        i32::from_le_bytes([b[8], b[9], b[10], b[11]]),
                        i32::from_le_bytes([b[12], b[13], b[14], b[15]]),
                    ]
                };
                let is_empty = |r: [i32; 4]| r[0] >= r[2] || r[1] >= r[3];
                let r1 = read_r(&b1);
                let r2 = read_r(&b2);
                let out = if is_empty(r1) {
                    [0, 0, 0, 0]
                } else {
                    let mut res = r1;
                    let inter = [
                        r1[0].max(r2[0]),
                        r1[1].max(r2[1]),
                        r1[2].min(r2[2]),
                        r1[3].min(r2[3]),
                    ];
                    if !is_empty(inter) {
                        let full_x = r2[0] <= r1[0] && r2[2] >= r1[2];
                        let full_y = r2[1] <= r1[1] && r2[3] >= r1[3];
                        if full_x && full_y {
                            res = [0, 0, 0, 0];
                        } else if full_x {
                            if r2[1] <= r1[1] {
                                res[1] = r2[3];
                            } else if r2[3] >= r1[3] {
                                res[3] = r2[1];
                            }
                        } else if full_y {
                            if r2[0] <= r1[0] {
                                res[0] = r2[2];
                            } else if r2[2] >= r1[2] {
                                res[2] = r2[0];
                            }
                        }
                    }
                    res
                };
                let mut out_bytes = [0u8; 16];
                for (i, v) in out.iter().enumerate() {
                    out_bytes[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
                }
                if !ctx.write_bytes(dst, &out_bytes) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(if is_empty(out) { 0 } else { 1 })
            }
            Win11TrapKind::StrCmpNA
            | Win11TrapKind::StrCmpNW
            | Win11TrapKind::StrCmpNIA
            | Win11TrapKind::StrCmpNIW
            | Win11TrapKind::Strncmp
            | Win11TrapKind::Wcsncmp => {
                let wide = matches!(
                    kind,
                    Win11TrapKind::StrCmpNW | Win11TrapKind::StrCmpNIW | Win11TrapKind::Wcsncmp
                );
                let ignore_case =
                    matches!(kind, Win11TrapKind::StrCmpNIA | Win11TrapKind::StrCmpNIW);
                let signed_n = !matches!(kind, Win11TrapKind::Strncmp | Win11TrapKind::Wcsncmp);
                let Some(s1) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(s2) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                let n = if signed_n {
                    let Some(raw_n) = ctx.read_arg_u32(2) else {
                        return Hle64Action::Decline;
                    };
                    let signed = raw_n as i32;
                    if signed <= 0 {
                        return Hle64Action::Return(0);
                    }
                    signed as usize
                } else {
                    let Some(raw_n) = ctx.read_arg(2) else {
                        return Hle64Action::Decline;
                    };
                    if raw_n == 0 {
                        return Hle64Action::Return(0);
                    }
                    raw_n as usize
                };
                if s1 == 0 || s2 == 0 || n > MAX_STR_COPY_UNITS {
                    return Hle64Action::Decline;
                }
                let unit = if wide { 2usize } else { 1usize };
                for i in 0..n {
                    let off = (i * unit) as u64;
                    let Some(c1) = ctx.read_bytes(s1.wrapping_add(off), unit) else {
                        return Hle64Action::Decline;
                    };
                    let Some(c2) = ctx.read_bytes(s2.wrapping_add(off), unit) else {
                        return Hle64Action::Decline;
                    };
                    let mut v1 = if wide {
                        u16::from_le_bytes([c1[0], c1[1]])
                    } else {
                        c1[0] as u16
                    };
                    let mut v2 = if wide {
                        u16::from_le_bytes([c2[0], c2[1]])
                    } else {
                        c2[0] as u16
                    };
                    if ignore_case {
                        if v1 >= 0x80 || v2 >= 0x80 {
                            return Hle64Action::Decline;
                        }
                        v1 = (v1 as u8).to_ascii_lowercase() as u16;
                        v2 = (v2 as u8).to_ascii_lowercase() as u16;
                    }
                    if v1 != v2 {
                        let res: i32 = if v1 < v2 { -1 } else { 1 };
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(res as u32 as u64);
                    }
                    if v1 == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(0);
                    }
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(0)
            }
            Win11TrapKind::StrStrA | Win11TrapKind::StrStrW => {
                let wide = kind == Win11TrapKind::StrStrW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(first) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(srch) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if first == 0 || srch == 0 {
                    return Hle64Action::Decline;
                }
                let mut needle = Vec::new();
                for i in 0..MAX_STR_COPY_UNITS {
                    let Some(ch) = ctx.read_bytes(srch.wrapping_add((i * unit) as u64), unit)
                    else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        break;
                    }
                    needle.push(val);
                    if i + 1 == MAX_STR_COPY_UNITS {
                        return Hle64Action::Decline;
                    }
                }
                if needle.is_empty() {
                    return Hle64Action::Decline;
                }
                let mut hay = Vec::new();
                for i in 0..MAX_STR_COPY_UNITS {
                    let Some(ch) = ctx.read_bytes(first.wrapping_add((i * unit) as u64), unit)
                    else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        break;
                    }
                    hay.push(val);
                    if i + 1 == MAX_STR_COPY_UNITS {
                        return Hle64Action::Decline;
                    }
                }
                let res = if needle.len() > hay.len() {
                    0
                } else {
                    hay.windows(needle.len())
                        .position(|w| w == needle.as_slice())
                        .map(|idx| first.wrapping_add((idx * unit) as u64))
                        .unwrap_or(0)
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(res)
            }
            Win11TrapKind::PathIsRelativeA | Win11TrapKind::PathIsRelativeW => {
                let wide = kind == Win11TrapKind::PathIsRelativeW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(path) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if path == 0 {
                    return Hle64Action::Return(1);
                }
                let Some(ch) = ctx.read_bytes(path, unit) else {
                    return Hle64Action::Decline;
                };
                let c0 = if wide {
                    u16::from_le_bytes([ch[0], ch[1]])
                } else {
                    ch[0] as u16
                };
                let is_rel = if c0 == 0 {
                    1u64
                } else if c0 == b'\\' as u16 {
                    0u64
                } else if (c0 < 0x80) && (c0 as u8).is_ascii_alphabetic() {
                    let Some(ch1) = ctx.read_bytes(path.wrapping_add(unit as u64), unit) else {
                        return Hle64Action::Decline;
                    };
                    let c1 = if wide {
                        u16::from_le_bytes([ch1[0], ch1[1]])
                    } else {
                        ch1[0] as u16
                    };
                    if c1 == b':' as u16 { 0 } else { 1 }
                } else {
                    1u64
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(is_rel)
            }
            Win11TrapKind::PathIsRootA | Win11TrapKind::PathIsRootW => {
                const MAX_PATH_IS_ROOT_UNITS: usize = 512;
                let wide = kind == Win11TrapKind::PathIsRootW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(path) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if path == 0 {
                    return Hle64Action::Decline;
                }
                let mut chars = Vec::with_capacity(16);
                let mut found_nul = false;
                for i in 0..MAX_PATH_IS_ROOT_UNITS {
                    let Some(ch) = ctx.read_bytes(path.wrapping_add((i * unit) as u64), unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == 0 {
                        found_nul = true;
                        break;
                    }
                    if !wide && val >= 0x80 {
                        return Hle64Action::Decline;
                    }
                    chars.push(val);
                }
                if !found_nul {
                    return Hle64Action::Decline;
                }
                let is_root = if chars.is_empty() {
                    false
                } else if chars.len() == 1 {
                    chars[0] == b'\\' as u16 || chars[0] == b'/' as u16
                } else if chars.len() == 3
                    && chars[0] < 0x80
                    && (chars[0] as u8).is_ascii_alphabetic()
                    && chars[1] == b':' as u16
                    && (chars[2] == b'\\' as u16 || chars[2] == b'/' as u16)
                {
                    true
                } else if chars.len() >= 5
                    && chars[0] == b'\\' as u16
                    && chars[1] == b'\\' as u16
                {
                    let rest = &chars[2..];
                    if let Some(slash_idx) = rest
                        .iter()
                        .position(|&c| c == b'\\' as u16 || c == b'/' as u16)
                    {
                        let share = &rest[slash_idx + 1..];
                        slash_idx > 0
                            && !share.is_empty()
                            && !share.iter().any(|&c| c == b'\\' as u16 || c == b'/' as u16)
                    } else {
                        false
                    }
                } else {
                    false
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(u64::from(is_root))
            }
            Win11TrapKind::CharNextA | Win11TrapKind::CharNextW => {
                let wide = kind == Win11TrapKind::CharNextW;
                let unit = if wide { 2usize } else { 1usize };
                let Some(ptr) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                if ptr == 0 {
                    return Hle64Action::Decline;
                }
                let Some(ch) = ctx.read_bytes(ptr, unit) else {
                    return Hle64Action::Decline;
                };
                let val = if wide {
                    u16::from_le_bytes([ch[0], ch[1]])
                } else {
                    ch[0] as u16
                };
                if !wide && val >= 0x80 {
                    return Hle64Action::Decline;
                }
                let next = if val == 0 {
                    ptr
                } else {
                    ptr.wrapping_add(unit as u64)
                };
                ctx.record_saved_us(1);
                Hle64Action::Return(next)
            }
            Win11TrapKind::CharPrevA | Win11TrapKind::CharPrevW => {
                let wide = kind == Win11TrapKind::CharPrevW;
                let Some(start) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(current) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if start == 0 || current == 0 {
                    return Hle64Action::Decline;
                }
                if current <= start {
                    ctx.record_saved_us(1);
                    return Hle64Action::Return(start);
                }
                if wide {
                    let prev = if current.wrapping_sub(start) < 2 {
                        start
                    } else {
                        current.wrapping_sub(2)
                    };
                    ctx.record_saved_us(1);
                    return Hle64Action::Return(prev);
                }
                let dist = current.wrapping_sub(start);
                if dist > (MAX_STR_COPY_UNITS as u64) {
                    return Hle64Action::Decline;
                }
                let Some(bytes) = ctx.read_bytes(start, dist as usize) else {
                    return Hle64Action::Decline;
                };
                if bytes.iter().any(|&b| b >= 0x80) {
                    return Hle64Action::Decline;
                }
                ctx.record_saved_us(1);
                Hle64Action::Return(current.wrapping_sub(1))
            }
            Win11TrapKind::Strchr | Win11TrapKind::Wcschr => {
                let wide = kind == Win11TrapKind::Wcschr;
                let unit = if wide { 2usize } else { 1usize };
                let Some(start) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(needle_raw) = ctx.read_arg_u32(1) else {
                    return Hle64Action::Decline;
                };
                if start == 0 {
                    return Hle64Action::Decline;
                }
                let needle = if wide {
                    (needle_raw & 0xFFFF) as u16
                } else {
                    (needle_raw & 0xFF) as u16
                };
                for i in 0..MAX_STR_COPY_UNITS {
                    let cur = start.wrapping_add((i * unit) as u64);
                    let Some(ch) = ctx.read_bytes(cur, unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == needle {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(cur);
                    }
                    if val == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(0);
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::Strrchr | Win11TrapKind::Wcsrchr => {
                let wide = kind == Win11TrapKind::Wcsrchr;
                let unit = if wide { 2usize } else { 1usize };
                let Some(start) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(needle_raw) = ctx.read_arg_u32(1) else {
                    return Hle64Action::Decline;
                };
                if start == 0 {
                    return Hle64Action::Decline;
                }
                let needle = if wide {
                    (needle_raw & 0xFFFF) as u16
                } else {
                    (needle_raw & 0xFF) as u16
                };
                let mut last_hit = 0u64;
                for i in 0..MAX_STR_COPY_UNITS {
                    let cur = start.wrapping_add((i * unit) as u64);
                    let Some(ch) = ctx.read_bytes(cur, unit) else {
                        return Hle64Action::Decline;
                    };
                    let val = if wide {
                        u16::from_le_bytes([ch[0], ch[1]])
                    } else {
                        ch[0] as u16
                    };
                    if val == needle {
                        last_hit = cur;
                    }
                    if val == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(last_hit);
                    }
                }
                Hle64Action::Decline
            }
            Win11TrapKind::Stricmp | Win11TrapKind::Wcsicmp => {
                let wide = kind == Win11TrapKind::Wcsicmp;
                let unit = if wide { 2usize } else { 1usize };
                let Some(s1) = ctx.read_arg(0) else {
                    return Hle64Action::Decline;
                };
                let Some(s2) = ctx.read_arg(1) else {
                    return Hle64Action::Decline;
                };
                if s1 == 0 || s2 == 0 {
                    return Hle64Action::Decline;
                }
                for i in 0..MAX_STR_COPY_UNITS {
                    let off = (i * unit) as u64;
                    let Some(c1) = ctx.read_bytes(s1.wrapping_add(off), unit) else {
                        return Hle64Action::Decline;
                    };
                    let Some(c2) = ctx.read_bytes(s2.wrapping_add(off), unit) else {
                        return Hle64Action::Decline;
                    };
                    let raw1 = if wide {
                        u16::from_le_bytes([c1[0], c1[1]])
                    } else {
                        c1[0] as u16
                    };
                    let raw2 = if wide {
                        u16::from_le_bytes([c2[0], c2[1]])
                    } else {
                        c2[0] as u16
                    };
                    if raw1 >= 0x80 || raw2 >= 0x80 {
                        return Hle64Action::Decline;
                    }
                    let v1 = (raw1 as u8).to_ascii_lowercase();
                    let v2 = (raw2 as u8).to_ascii_lowercase();
                    if v1 != v2 {
                        let res: i32 = if v1 < v2 { -1 } else { 1 };
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(res as u32 as u64);
                    }
                    if v1 == 0 {
                        ctx.record_saved_us(1);
                        return Hle64Action::Return(0);
                    }
                }
                Hle64Action::Decline
            }
        }
    }

    pub fn temporarily_unpatch<M: GuestPhysMem64 + ?Sized>(
        &self,
        phys: &mut M,
        rip: u64,
    ) -> Option<u64> {
        let va = self.find_trap_va(rip)?;
        let entry = self.traps_by_va.get(&va)?;
        if !entry.active {
            return None;
        }
        phys.write_phys_bytes(entry.pa, &entry.original_bytes);
        phys.note_code_write(entry.pa, entry.original_bytes.len());
        Some(va)
    }

    pub fn repatch_trap<M: GuestPhysMem64 + ?Sized>(&self, phys: &mut M, trap_va: u64) {
        if let Some(entry) = self.traps_by_va.get(&trap_va)
            && entry.active
        {
            phys.write_phys_bytes(entry.pa, &entry.trap_bytes);
            phys.note_code_write(entry.pa, entry.trap_bytes.len());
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

    #[test]
    fn auto_discovers_and_patches_microsoft_pe64_modules() {
        let mut ram = FlatRam64::new(0x50_0000);
        let mut pt = PtBuilder::new(0x1_0000);

        // Map ntoskrnl.exe on a 2 MiB large page (typical Windows x64 kernel mapping).
        let ntos_va = 0xFFFF_F800_0400_0000u64;
        pt.map_2m(&mut ram, ntos_va, 0x20_0000, PTE_PRESENT | PTE_WRITABLE);

        // Map user-mode DLLs and an unrelated third-party DLL on 4 KiB pages.
        let ntdll_va = 0x0000_7FF9_1000_0000u64;
        let kernel32_va = 0x0000_7FF9_2000_0000u64;
        let msvcrt_va = 0x0000_7FF9_3000_0000u64;
        let win32k_va = 0xFFFF_F960_0010_0000u64;
        let thirdparty_va = 0x0000_7FF9_4000_0000u64;
        for (va_base, pa_base) in [
            (ntdll_va, 0x10_0000u64),
            (kernel32_va, 0x11_0000u64),
            (msvcrt_va, 0x12_0000u64),
            (win32k_va, 0x13_0000u64),
            (thirdparty_va, 0x14_0000u64),
        ] {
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
            ntos_va,
            "ntoskrnl.exe",
            &[
                ("KeStallExecutionProcessor", 0x1010, None),
                ("memcpy", 0x1020, None),
                ("RtlZeroMemory", 0x1030, None),
            ],
        );
        // Set OptionalHeader.ImageBase on ntdll to test the direct-lookup fast path as well.
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            ntdll_va,
            "ntdll.dll",
            &[
                ("RtlComputeCrc32", 0x1010, None),
                ("RtlCompareMemory", 0x1020, None),
                ("memset", 0x1030, None),
            ],
        );
        assert!(write_va_u64(
            &mut ram,
            pt.cr3,
            ntdll_va + 0x80 + 24 + 24,
            ntdll_va,
            TranslateOptions64::default(),
        ));
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            kernel32_va,
            "kernel32.dll",
            &[
                ("GetTickCount", 0x1010, None),
                ("GetTickCount64", 0x1020, None),
                ("QueryPerformanceFrequency", 0x1030, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            msvcrt_va,
            "msvcrt.dll",
            &[("strlen", 0x1010, None), ("wcslen", 0x1020, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            win32k_va,
            "win32k.sys",
            &[("memcmp", 0x1010, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            thirdparty_va,
            "thirdparty.dll",
            &[("memcpy", 0x1010, None)],
        );

        let mut bridge = Hle64Bridge::new();
        let patched = bridge.auto_discover_and_patch(&mut ram, pt.cr3);
        assert_eq!(patched, 12);
        assert_eq!(bridge.active_trap_count(), 12);

        // Verify supported modules were patched with UD2.
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntos_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntdll_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, kernel32_va + 0x1020, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, msvcrt_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, win32k_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );

        // Verify unrelated third-party DLL was NOT patched.
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, thirdparty_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            vec![0x48, 0x83]
        );

        // Calling auto_discover_and_patch again is idempotent (0 new patches).
        assert_eq!(bridge.auto_discover_and_patch(&mut ram, pt.cr3), 0);
    }

    #[test]
    fn executes_x64_memory_string_crc_and_tick_traps() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);

        let stack_va = 0x0000_0000_0010_0000u64;
        let buf_va = 0x0000_0000_0020_0000u64;
        pt.map_4k(&mut ram, stack_va, 0x5_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        // Map 3 contiguous virtual pages for buffer tests (including cross-page strlen/wcslen).
        for i in 0..3u64 {
            pt.map_4k(
                &mut ram,
                buf_va + i * 0x1000,
                0x6_0000 + i * 0x1000,
                PTE_PRESENT | PTE_WRITABLE | PTE_USER,
            );
        }

        let ntdll_va = 0x0000_7FF9_1000_0000u64;
        let kernel32_va = 0x0000_7FF9_2000_0000u64;
        let ntos_va = 0xFFFF_F800_0100_0000u64;
        for (va_base, pa_base) in [
            (ntdll_va, 0x10_0000u64),
            (kernel32_va, 0x11_0000u64),
            (ntos_va, 0x12_0000u64),
        ] {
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
            ntdll_va,
            "ntdll.dll",
            &[
                ("memcpy", 0x1010, None),
                ("memmove", 0x1020, None),
                ("memset", 0x1030, None),
                ("RtlFillMemory", 0x1040, None),
                ("RtlZeroMemory", 0x1050, None),
                ("memcmp", 0x1060, None),
                ("RtlCompareMemory", 0x1070, None),
                ("strlen", 0x1080, None),
                ("wcslen", 0x1090, None),
                ("RtlComputeCrc32", 0x10A0, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            kernel32_va,
            "kernel32.dll",
            &[
                ("GetTickCount", 0x1010, None),
                ("GetTickCount64", 0x1020, None),
                ("QueryPerformanceFrequency", 0x1030, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            ntos_va,
            "ntoskrnl.exe",
            &[("KeStallExecutionProcessor", 0x1010, None)],
        );

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.auto_discover_and_patch(&mut ram, pt.cr3), 14);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let ret_rip = 0x0000_7FF7_1234_5678u64;

        // 1. memcpy(dst, src, len)
        let src_va = buf_va + 0x100;
        let dst_va = buf_va + 0x200;
        assert!(write_va_bytes(&mut ram, pt.cr3, src_va, b"hello-vibeos-x64", TranslateOptions64::default()));
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1010, ret_rip, rsp, &[dst_va, src_va, 16]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), dst_va);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, dst_va, 16, TranslateOptions64::default()).unwrap(),
            b"hello-vibeos-x64"
        );

        // 2. memmove overlapping forward (dst = src + 4)
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1020, ret_rip, rsp, &[dst_va + 4, dst_va, 8]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), dst_va + 4);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, dst_va, 12, TranslateOptions64::default()).unwrap(),
            b"hellhello-vi"
        );

        // 3. memset(dst, 0xAB, 12)
        let fill_va = buf_va + 0x300;
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1030, ret_rip, rsp, &[fill_va, 0xAB, 12]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), fill_va);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, fill_va, 12, TranslateOptions64::default()).unwrap(),
            vec![0xABu8; 12]
        );

        // 4. RtlFillMemory(dst, count=8, fill=0x5C) -- note Windows (dst, len, fill) arg order!
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1040, ret_rip, rsp, &[fill_va, 8, 0x5C]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, fill_va, 12, TranslateOptions64::default()).unwrap(),
            vec![0x5C, 0x5C, 0x5C, 0x5C, 0x5C, 0x5C, 0x5C, 0x5C, 0xAB, 0xAB, 0xAB, 0xAB]
        );

        // 5. RtlZeroMemory(dst, 12)
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1050, ret_rip, rsp, &[fill_va, 12]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, fill_va, 12, TranslateOptions64::default()).unwrap(),
            vec![0u8; 12]
        );

        // 6. memcmp & RtlCompareMemory
        let cmp_a = buf_va + 0x400;
        let cmp_b = buf_va + 0x420;
        assert!(write_va_bytes(&mut ram, pt.cr3, cmp_a, b"abcdef", TranslateOptions64::default()));
        assert!(write_va_bytes(&mut ram, pt.cr3, cmp_b, b"abcxyz", TranslateOptions64::default()));
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1060, ret_rip, rsp, &[cmp_a, cmp_b, 3]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);

        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1060, ret_rip, rsp, &[cmp_a, cmp_b, 6]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert!((cpu.get_reg(Reg64::Rax) as i64) < 0);

        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1070, ret_rip, rsp, &[cmp_a, cmp_b, 6]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 3);

        // 7. strlen across a 4 KiB page boundary
        let str_va = buf_va + 0x0FF8;
        assert!(write_va_bytes(&mut ram, pt.cr3, str_va, b"cross-page-string\0", TranslateOptions64::default()));
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1080, ret_rip, rsp, &[str_va]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 17);

        // 8. wcslen across a 4 KiB page boundary (UTF-16LE)
        let wstr_va = buf_va + 0x1FFA;
        let mut wide = Vec::new();
        for ch in "Win11x64".encode_utf16() {
            wide.extend_from_slice(&ch.to_le_bytes());
        }
        wide.extend_from_slice(&0u16.to_le_bytes());
        assert!(write_va_bytes(&mut ram, pt.cr3, wstr_va, &wide, TranslateOptions64::default()));
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1090, ret_rip, rsp, &[wstr_va]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 8);

        // 9. RtlComputeCrc32 standard vector ("123456789" -> 0xCBF43926) and incremental partial CRC
        let crc_va = buf_va + 0x500;
        assert!(write_va_bytes(&mut ram, pt.cr3, crc_va, b"123456789", TranslateOptions64::default()));
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x10A0, ret_rip, rsp, &[0, crc_va, 9]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0xCBF4_3926);

        setup_call(&mut cpu, &mut ram, ntdll_va + 0x10A0, ret_rip, rsp, &[0, crc_va, 4]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        let partial = cpu.get_reg(Reg64::Rax);
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x10A0, ret_rip, rsp, &[partial, crc_va + 4, 5]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0xCBF4_3926);

        // 10. GetTickCount, GetTickCount64, QueryPerformanceFrequency
        setup_call(&mut cpu, &mut ram, kernel32_va + 0x1010, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        let t1 = cpu.get_reg(Reg64::Rax);

        setup_call(&mut cpu, &mut ram, kernel32_va + 0x1020, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        let t2 = cpu.get_reg(Reg64::Rax);
        assert!(t2 > t1);

        let freq_va = buf_va + 0x600;
        setup_call(&mut cpu, &mut ram, kernel32_va + 0x1030, ret_rip, rsp, &[freq_va]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_va_u64(&ram, pt.cr3, freq_va), Some(DEFAULT_QPC_FREQUENCY_HZ));

        // 11. KeStallExecutionProcessor at CPL 0 -> fast no-op
        cpu.cpl = 0;
        setup_call(&mut cpu, &mut ram, ntos_va + 0x1010, ret_rip, rsp, &[2500]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_rip(), ret_rip);
        assert_eq!(
            bridge.telemetry().per_trap["ntoskrnl.exe!KeStallExecutionProcessor"].saved_us,
            2500
        );
    }

    #[test]
    fn unpatch_and_repatch_roundtrip_preserves_clean_ram_and_traps() {
        let mut ram = FlatRam64::new(0x30_0000);
        let mut pt = PtBuilder::new(0x1_0000);

        let ntdll_va = 0x0000_7FF9_1000_0000u64;
        let stack_va = 0x0000_0000_0010_0000u64;
        pt.map_4k(&mut ram, stack_va, 0x5_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        for i in 0..4u64 {
            pt.map_4k(
                &mut ram,
                ntdll_va + i * 0x1000,
                0x10_0000 + i * 0x1000,
                PTE_PRESENT | PTE_WRITABLE | PTE_USER,
            );
        }

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            ntdll_va,
            "ntdll.dll",
            &[("memcpy", 0x1010, None), ("memset", 0x1020, None)],
        );
        let clean_ram_before = ram.ram.clone();

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.auto_discover_and_patch(&mut ram, pt.cr3), 2);
        assert_ne!(ram.ram, clean_ram_before);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntdll_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );

        // Unpatch for clean snapshot save: RAM matches pre-patch bytes byte-for-byte.
        bridge.unpatch_all_into(&mut ram);
        assert_eq!(ram.ram, clean_ram_before);
        assert!(bridge.is_active());
        assert_eq!(bridge.active_trap_count(), 2);

        // Repatch after snapshot save: trap opcodes are back and traps still dispatch.
        bridge.repatch_all_into(&mut ram);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntdll_va + 0x1010, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, ntdll_va + 0x1020, 2, TranslateOptions64::default()).unwrap(),
            TRAP_OPCODE_UD2
        );

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let ret_rip = 0x0000_7FF7_9999_0000u64;
        setup_call(&mut cpu, &mut ram, ntdll_va + 0x1020, ret_rip, rsp, &[stack_va + 0x100, 0x42, 8]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_rip(), ret_rip);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, stack_va + 0x100, 8, TranslateOptions64::default()).unwrap(),
            vec![0x42u8; 8]
        );
    }

    #[test]
    fn executes_x64_fast_ui_traps_and_discovers_ui_modules() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);

        let stack_va = 0x0000_0000_0010_0000u64;
        let data_va = 0x0000_0000_0020_0000u64;
        pt.map_4k(&mut ram, stack_va, 0x5_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        pt.map_4k(&mut ram, data_va, 0x6_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);

        let user32_va = 0x0000_7FF9_1000_0000u64;
        let dwmapi_va = 0x0000_7FF9_2000_0000u64;
        let gdi32_va = 0x0000_7FF9_3000_0000u64;
        let msimg32_va = 0x0000_7FF9_4000_0000u64;
        for (va_base, pa_base) in [
            (user32_va, 0x10_0000u64),
            (dwmapi_va, 0x11_0000u64),
            (gdi32_va, 0x12_0000u64),
            (msimg32_va, 0x13_0000u64),
        ] {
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
            user32_va,
            "user32.dll",
            &[
                ("SystemParametersInfoW", 0x1010, None),
                ("SystemParametersInfoA", 0x1020, None),
                ("AnimateWindow", 0x1030, None),
                ("SetLayeredWindowAttributes", 0x1040, None),
                ("SetTimer", 0x1050, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            dwmapi_va,
            "dwmapi.dll",
            &[("DwmFlush", 0x1010, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            gdi32_va,
            "gdi32.dll",
            &[("GdiFlush", 0x1010, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            msimg32_va,
            "msimg32.dll",
            &[
                ("AlphaBlend", 0x1010, None),
                ("TransparentBlt", 0x1020, None),
                ("GradientFill", 0x1030, None),
            ],
        );

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.auto_discover_and_patch(&mut ram, pt.cr3), 10);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let ret_rip = 0x0000_7FF7_5555_0000u64;
        let out_va = data_va + 0x20;

        // SystemParametersInfoW: animation query writes 1u32 (TRUE) and returns TRUE (1).
        for spi in [0x1002u64, 0x1004, 0x1006, 0x1012, 0x1014, 0x1016, 0x1018, 0x1042] {
            assert!(write_va_bytes(
                &mut ram,
                pt.cr3,
                out_va,
                &0u32.to_le_bytes(),
                TranslateOptions64::default()
            ));
            setup_call(&mut cpu, &mut ram, user32_va + 0x1010, ret_rip, rsp, &[spi, 0, out_va, 0]);
            assert!(bridge.handle_trap(&mut cpu, &mut ram));
            assert_eq!(cpu.get_reg(Reg64::Rax), 1);
            assert_eq!(cpu.get_rip(), ret_rip);
            assert_eq!(read_va_u32(&ram, pt.cr3, out_va), Some(1));
        }

        // SystemParametersInfoW: SPI_GETMENUSHOWDELAY (0x006A) writes 25u32 ms and returns TRUE (1).
        assert!(write_va_bytes(
            &mut ram,
            pt.cr3,
            out_va,
            &400u32.to_le_bytes(),
            TranslateOptions64::default()
        ));
        setup_call(&mut cpu, &mut ram, user32_va + 0x1010, ret_rip, rsp, &[0x006A, 0, out_va, 0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_va_u32(&ram, pt.cr3, out_va), Some(0));

        // SystemParametersInfoW: SPI_GETDROPSHADOW (0x1024) declines and leaves output untouched.
        assert!(write_va_bytes(
            &mut ram,
            pt.cr3,
            out_va,
            &1u32.to_le_bytes(),
            TranslateOptions64::default()
        ));
        setup_call(&mut cpu, &mut ram, user32_va + 0x1010, ret_rip, rsp, &[0x1024, 0, out_va, 0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(read_va_u32(&ram, pt.cr3, out_va), Some(1));

        // SystemParametersInfoW: null pvParam declines.
        setup_call(&mut cpu, &mut ram, user32_va + 0x1010, ret_rip, rsp, &[0x1002, 0, 0, 0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // SystemParametersInfoA: animation query also writes 1u32 (TRUE) and returns TRUE (1).
        assert!(write_va_bytes(
            &mut ram,
            pt.cr3,
            out_va,
            &0u32.to_le_bytes(),
            TranslateOptions64::default()
        ));
        setup_call(&mut cpu, &mut ram, user32_va + 0x1020, ret_rip, rsp, &[0x1016, 0, out_va, 0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_va_u32(&ram, pt.cr3, out_va), Some(1));

        // AnimateWindow: rewrites RDX (dwTime) to 32 when 0 or > 40 and declines to guest code.
        setup_call(&mut cpu, &mut ram, user32_va + 0x1030, ret_rip, rsp, &[0x1234, 250, 0x10]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rdx), 32);

        setup_call(&mut cpu, &mut ram, user32_va + 0x1030, ret_rip, rsp, &[0x1234, 0, 0x10]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rdx), 32);

        setup_call(&mut cpu, &mut ram, user32_va + 0x1030, ret_rip, rsp, &[0x1234, 30, 0x10]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rdx), 30);

        // SetLayeredWindowAttributes: preserves LWA_ALPHA values untouched and declines.
        setup_call(&mut cpu, &mut ram, user32_va + 0x1040, ret_rip, rsp, &[0x1234, 0, 128, 0x02]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::R8), 128);

        // SetLayeredWindowAttributes: leaves R8 alone when LWA_ALPHA is clear or alpha is 0.
        setup_call(&mut cpu, &mut ram, user32_va + 0x1040, ret_rip, rsp, &[0x1234, 0, 128, 0x01]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::R8), 128);

        setup_call(&mut cpu, &mut ram, user32_va + 0x1040, ret_rip, rsp, &[0x1234, 0, 0, 0x02]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::R8), 0);

        // SetTimer: rewrites R8 (uElapse) in 10..=25 ms to 4 ms and declines.
        setup_call(&mut cpu, &mut ram, user32_va + 0x1050, ret_rip, rsp, &[0x1234, 1, 15, 0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::R8), 4);

        setup_call(&mut cpu, &mut ram, user32_va + 0x1050, ret_rip, rsp, &[0x1234, 1, 100, 0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::R8), 100);

        // DwmFlush returns S_OK (0) and GdiFlush returns TRUE (1).
        setup_call(&mut cpu, &mut ram, dwmapi_va + 0x1010, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), STATUS_SUCCESS);
        assert_eq!(cpu.get_rip(), ret_rip);

        setup_call(&mut cpu, &mut ram, gdi32_va + 0x1010, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(cpu.get_rip(), ret_rip);

        // AlphaBlend: zero destination area fast-returns TRUE (1).
        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1010,
            ret_rip,
            rsp,
            &[1, 0, 0, 0, 10, 2, 0, 0, 10, 10, 0x00FF_0000],
        );
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);

        // AlphaBlend: zero srcConstAlpha and alphaFormat fast-returns TRUE (1).
        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1010,
            ret_rip,
            rsp,
            &[1, 0, 0, 10, 10, 2, 0, 0, 10, 10, 0x0000_0000],
        );
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);

        // AlphaBlend: non-zero area and alpha declines cleanly.
        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1010,
            ret_rip,
            rsp,
            &[1, 0, 0, 10, 10, 2, 0, 0, 10, 10, 0x00FF_0000],
        );
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // TransparentBlt: zero hDest fast-returns TRUE (1); non-zero declines.
        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1020,
            ret_rip,
            rsp,
            &[1, 0, 0, 10, 0],
        );
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);

        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1020,
            ret_rip,
            rsp,
            &[1, 0, 0, 10, 10],
        );
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // GradientFill: zero nVertex or nMesh fast-returns TRUE (1); non-zero declines.
        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1030,
            ret_rip,
            rsp,
            &[1, data_va, 0, data_va + 0x40, 2, 0],
        );
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);

        setup_call(
            &mut cpu,
            &mut ram,
            msimg32_va + 0x1030,
            ret_rip,
            rsp,
            &[1, data_va, 2, data_va + 0x40, 1, 0],
        );
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
    }

    #[test]
    fn explorer_leaf_interlocked_teb_rect_and_string_handlers_64() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);

        let stack_va = 0x0000_0000_0010_0000u64;
        let data_va = 0x0000_0000_0020_0000u64;
        let teb_va = 0x0000_0000_0030_0000u64;
        pt.map_4k(&mut ram, stack_va, 0x5_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        pt.map_4k(&mut ram, data_va, 0x6_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        // TEB spans two pages because TlsSlots starts at offset 0x1480.
        pt.map_4k(&mut ram, teb_va, 0x7_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);
        pt.map_4k(&mut ram, teb_va + 0x1000, 0x8_0000, PTE_PRESENT | PTE_WRITABLE | PTE_USER);

        let k32_va = 0x0000_7FF9_3000_0000u64;
        let u32_va = 0x0000_7FF9_4000_0000u64;
        for (va_base, pa_base) in [(k32_va, 0x10_0000u64), (u32_va, 0x11_0000u64)] {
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
            k32_va,
            "kernel32.dll",
            &[
                ("InterlockedIncrement", 0x1010, None),
                ("InterlockedDecrement", 0x1020, None),
                ("InterlockedExchange", 0x1030, None),
                ("InterlockedCompareExchange", 0x1040, None),
                ("GetLastError", 0x1050, None),
                ("SetLastError", 0x1060, None),
                ("GetCurrentThreadId", 0x1070, None),
                ("GetCurrentProcessId", 0x1080, None),
                ("TlsGetValue", 0x1090, None),
                ("TlsSetValue", 0x10A0, None),
                ("lstrcpyA", 0x10B0, None),
                ("lstrcpyW", 0x10C0, None),
                ("lstrcatA", 0x10D0, None),
                ("lstrcatW", 0x10E0, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            u32_va,
            "user32.dll",
            &[("SetRectEmpty", 0x1010, None)],
        );

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.install_module_traps(&mut ram, "kernel32.dll", k32_va, pt.cr3), 14);
        assert_eq!(bridge.install_module_traps(&mut ram, "user32.dll", u32_va, pt.cr3), 1);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            gs_base: teb_va,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let ret_rip = 0x0000_7FF7_1234_5678u64;
        let opts_w = TranslateOptions64 { write: true, user: true };
        let opts_r = TranslateOptions64 { write: false, user: true };

        let read_u32_va = |ram: &FlatRam64, va: u64| -> u32 {
            let b = read_va_bytes(ram, pt.cr3, va, 4, opts_r).unwrap();
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        };
        let read_u64_va = |ram: &FlatRam64, va: u64| -> u64 {
            read_va_u64(ram, pt.cr3, va).unwrap()
        };

        // InterlockedIncrement / Decrement / Exchange / CompareExchange
        write_va_bytes(&mut ram, pt.cr3, data_va, &10u32.to_le_bytes(), opts_w);
        setup_call(&mut cpu, &mut ram, k32_va + 0x1010, ret_rip, rsp, &[data_va]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!((cpu.get_reg(Reg64::Rax), cpu.get_rip(), cpu.get_reg(Reg64::Rsp)), (11, ret_rip, rsp + 8));
        assert_eq!(read_u32_va(&ram, data_va), 11);

        setup_call(&mut cpu, &mut ram, k32_va + 0x1020, ret_rip, rsp, &[data_va]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!((cpu.get_reg(Reg64::Rax), read_u32_va(&ram, data_va)), (10, 10));

        setup_call(&mut cpu, &mut ram, k32_va + 0x1030, ret_rip, rsp, &[data_va, 42]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!((cpu.get_reg(Reg64::Rax), read_u32_va(&ram, data_va)), (10, 42));

        // CompareExchange miss keeps 42; hit writes 99 and returns old 42.
        setup_call(&mut cpu, &mut ram, k32_va + 0x1040, ret_rip, rsp, &[data_va, 99, 7]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!((cpu.get_reg(Reg64::Rax), read_u32_va(&ram, data_va)), (42, 42));

        setup_call(&mut cpu, &mut ram, k32_va + 0x1040, ret_rip, rsp, &[data_va, 99, 42]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!((cpu.get_reg(Reg64::Rax), read_u32_va(&ram, data_va)), (42, 99));

        // Null pointer declines cleanly.
        setup_call(&mut cpu, &mut ram, k32_va + 0x1010, ret_rip, rsp, &[0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // TEB reads/writes: PID, TID, LastError, TLS slots 0..63
        write_va_bytes(&mut ram, pt.cr3, teb_va + TEB64_PROCESS_ID_OFF, &0x1111u32.to_le_bytes(), opts_w);
        write_va_bytes(&mut ram, pt.cr3, teb_va + TEB64_THREAD_ID_OFF, &0x2222u32.to_le_bytes(), opts_w);
        write_va_bytes(&mut ram, pt.cr3, teb_va + TEB64_LAST_ERROR_OFF, &0x0005u32.to_le_bytes(), opts_w);

        setup_call(&mut cpu, &mut ram, k32_va + 0x1080, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0x1111);

        setup_call(&mut cpu, &mut ram, k32_va + 0x1070, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0x2222);

        setup_call(&mut cpu, &mut ram, k32_va + 0x1050, ret_rip, rsp, &[]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0x0005);

        cpu.set_reg(Reg64::Rax, 0xDEAD_BEEF);
        setup_call(&mut cpu, &mut ram, k32_va + 0x1060, ret_rip, rsp, &[0x007B]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0xDEAD_BEEF);
        assert_eq!(read_u32_va(&ram, teb_va + TEB64_LAST_ERROR_OFF), 0x007B);

        // TlsSetValue keeps LastError; TlsGetValue clears LastError to 0.
        let tls_val = 0x0000_0123_4567_89ABu64;
        setup_call(&mut cpu, &mut ram, k32_va + 0x10A0, ret_rip, rsp, &[7, tls_val]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_u64_va(&ram, teb_va + TEB64_TLS_SLOTS_OFF + 7 * 8), tls_val);
        assert_eq!(read_u32_va(&ram, teb_va + TEB64_LAST_ERROR_OFF), 0x007B);

        setup_call(&mut cpu, &mut ram, k32_va + 0x1090, ret_rip, rsp, &[7]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), tls_val);
        assert_eq!(read_u32_va(&ram, teb_va + TEB64_LAST_ERROR_OFF), 0);

        // Slot >= 64 declines cleanly.
        setup_call(&mut cpu, &mut ram, k32_va + 0x1090, ret_rip, rsp, &[64]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        setup_call(&mut cpu, &mut ram, k32_va + 0x10A0, ret_rip, rsp, &[64, 1]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // Null GS base declines cleanly.
        cpu.gs_base = 0;
        setup_call(&mut cpu, &mut ram, k32_va + 0x1050, ret_rip, rsp, &[]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // SetRectEmpty
        let rect_va = data_va + 0x40;
        write_va_bytes(&mut ram, pt.cr3, rect_va, &[1u8; 16], opts_w);
        setup_call(&mut cpu, &mut ram, u32_va + 0x1010, ret_rip, rsp, &[rect_va]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_va_bytes(&ram, pt.cr3, rect_va, 16, opts_r).unwrap(), vec![0u8; 16]);
        setup_call(&mut cpu, &mut ram, u32_va + 0x1010, ret_rip, rsp, &[0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);

        // lstrcpyA / lstrcatA / lstrcpyW / lstrcatW
        let s_dst = data_va + 0x100;
        let s_src = data_va + 0x200;
        let s_cat = data_va + 0x300;
        write_va_bytes(&mut ram, pt.cr3, s_src, b"Shell\0", opts_w);
        write_va_bytes(&mut ram, pt.cr3, s_cat, b"32.dll\0", opts_w);
        setup_call(&mut cpu, &mut ram, k32_va + 0x10B0, ret_rip, rsp, &[s_dst, s_src]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), s_dst);
        setup_call(&mut cpu, &mut ram, k32_va + 0x10D0, ret_rip, rsp, &[s_dst, s_cat]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), s_dst);
        assert_eq!(read_va_bytes(&ram, pt.cr3, s_dst, 12, opts_r).unwrap(), b"Shell32.dll\0");

        let w_src: [u8; 6] = [b'H', 0, b'i', 0, 0, 0];
        let w_cat: [u8; 4] = [b'!', 0, 0, 0];
        write_va_bytes(&mut ram, pt.cr3, s_src, &w_src, opts_w);
        write_va_bytes(&mut ram, pt.cr3, s_cat, &w_cat, opts_w);
        setup_call(&mut cpu, &mut ram, k32_va + 0x10C0, ret_rip, rsp, &[s_dst, s_src]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), s_dst);
        setup_call(&mut cpu, &mut ram, k32_va + 0x10E0, ret_rip, rsp, &[s_dst, s_cat]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), s_dst);
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, s_dst, 8, opts_r).unwrap(),
            vec![b'H', 0, b'i', 0, b'!', 0, 0, 0]
        );

        // Null pointer declines cleanly on lstrcpyA.
        setup_call(&mut cpu, &mut ram, k32_va + 0x10B0, ret_rip, rsp, &[0, s_src]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
    }

    #[test]
    fn shlwapi_crt_and_nt_leaf_string_and_memory_handlers() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);

        let shl_va = 0x0000_7FF7_3000_0000u64;
        let crt_va = 0x0000_7FF7_3001_0000u64;
        let nt_va = 0x0000_7FF7_3002_0000u64;
        let data_va = 0x0000_7FF7_4000_0000u64;
        let stack_va = 0x0000_7FF7_5000_0000u64;

        let flags = PTE_PRESENT | PTE_WRITABLE | PTE_USER;
        pt.map_4k(&mut ram, data_va, 0x6_0000, flags);
        pt.map_4k(&mut ram, stack_va, 0x5_0000, flags);
        for (va_base, pa_base) in [
            (shl_va, 0x10_0000u64),
            (crt_va, 0x11_0000u64),
            (nt_va, 0x12_0000u64),
        ] {
            for i in 0..4u64 {
                pt.map_4k(&mut ram, va_base + i * 0x1000, pa_base + i * 0x1000, flags);
            }
        }

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            shl_va,
            "shlwapi.dll",
            &[
                ("StrCmpA", 0x1010, None),
                ("StrCmpIA", 0x1020, None),
                ("StrCmpW", 0x1030, None),
                ("StrCmpIW", 0x1040, None),
                ("StrCpyNA", 0x1050, None),
                ("StrCpyNW", 0x1060, None),
                ("PathFindFileNameA", 0x1070, None),
                ("PathFindFileNameW", 0x1080, None),
                ("PathFindExtensionA", 0x1090, None),
                ("PathFindExtensionW", 0x10A0, None),
                ("StrChrA", 0x10B0, None),
                ("StrChrW", 0x10C0, None),
                ("StrRChrA", 0x10D0, None),
                ("StrRChrW", 0x10E0, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            crt_va,
            "msvcrt.dll",
            &[
                ("strcmp", 0x1010, None),
                ("wcscmp", 0x1020, None),
                ("memchr", 0x1030, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            nt_va,
            "ntdll.dll",
            &[
                ("RtlEqualMemory", 0x1010, None),
                ("RtlFillMemoryUlong", 0x1020, None),
            ],
        );

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.install_module_traps(&mut ram, "shlwapi.dll", shl_va, pt.cr3), 14);
        assert_eq!(bridge.install_module_traps(&mut ram, "msvcrt.dll", crt_va, pt.cr3), 3);
        assert_eq!(bridge.install_module_traps(&mut ram, "ntdll.dll", nt_va, pt.cr3), 2);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let ret_rip = 0x0000_7FF7_6666_0000u64;
        let opts_w = TranslateOptions64 {
            write: true,
            user: true,
        };
        let opts_r = TranslateOptions64 {
            write: false,
            user: true,
        };

        let buf_a = data_va + 0x100;
        let buf_b = data_va + 0x300;
        let out_va = data_va + 0x500;

        let write_w = |ram: &mut FlatRam64, va: u64, s: &str| {
            let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
            for cu in s.encode_utf16() {
                bytes.extend_from_slice(&cu.to_le_bytes());
            }
            bytes.extend_from_slice(&[0, 0]);
            write_va_bytes(ram, pt.cr3, va, &bytes, opts_w);
        };

        // PathFindFileNameA / W
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"C:\\Windows\\explorer.exe\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1070, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 11);

        write_w(&mut ram, buf_b, "C:\\dir\\notes.txt");
        setup_call(&mut cpu, &mut ram, shl_va + 0x1080, ret_rip, rsp, &[buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b + 14);

        // PathFindExtensionA / W
        setup_call(&mut cpu, &mut ram, shl_va + 0x1090, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 19);
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"C:\\dir.v1\\noext\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1090, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 15);

        setup_call(&mut cpu, &mut ram, shl_va + 0x10A0, ret_rip, rsp, &[buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b + 24);

        // StrChrA / W and StrRChrA / W
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"abacad\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x10B0, ret_rip, rsp, &[buf_a, b'a' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a);
        setup_call(&mut cpu, &mut ram, shl_va + 0x10B0, ret_rip, rsp, &[buf_a, b'z' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        setup_call(&mut cpu, &mut ram, shl_va + 0x10D0, ret_rip, rsp, &[buf_a, 0, b'a' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 4);

        write_w(&mut ram, buf_b, "abacad");
        setup_call(&mut cpu, &mut ram, shl_va + 0x10C0, ret_rip, rsp, &[buf_b, b'c' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b + 6);
        setup_call(&mut cpu, &mut ram, shl_va + 0x10E0, ret_rip, rsp, &[buf_b, 0, b'a' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b + 8);

        // StrCmpA / StrCmpIA / StrCpyNA
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"Hello\0", opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, b"hello\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1020, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1050, ret_rip, rsp, &[out_va, buf_a, 4]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), out_va);
        assert_eq!(read_va_bytes(&ram, pt.cr3, out_va, 4, opts_r).unwrap(), b"Hel\0");

        // strcmp / wcscmp / memchr
        setup_call(&mut cpu, &mut ram, crt_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);
        write_w(&mut ram, buf_a, "abc");
        write_w(&mut ram, buf_b, "abd");
        setup_call(&mut cpu, &mut ram, crt_va + 0x1020, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"xyz123", opts_w);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1030, ret_rip, rsp, &[buf_a, b'1' as u64, 6]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 3);

        // RtlEqualMemory / RtlFillMemoryUlong
        write_va_bytes(&mut ram, pt.cr3, buf_a, &[1, 2, 3, 4], opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, &[1, 2, 3, 4], opts_w);
        setup_call(&mut cpu, &mut ram, nt_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b, 4]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);

        write_va_bytes(&mut ram, pt.cr3, out_va, &[0u8; 16], opts_w);
        setup_call(&mut cpu, &mut ram, nt_va + 0x1020, ret_rip, rsp, &[out_va, 12, 0x1122_3344]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(
            read_va_bytes(&ram, pt.cr3, out_va, 16, opts_r).unwrap(),
            vec![0x44, 0x33, 0x22, 0x11, 0x44, 0x33, 0x22, 0x11, 0x44, 0x33, 0x22, 0x11, 0, 0, 0, 0]
        );

        // Null pointer declines cleanly.
        setup_call(&mut cpu, &mut ram, shl_va + 0x1070, ret_rip, rsp, &[0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
    }

    #[test]
    fn com_pidl_nt_string_rect_shlwapi_and_crt_extended_leaf_handlers() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);
        let opts_r = TranslateOptions64 { write: false, user: true };
        let opts_w = TranslateOptions64 { write: true, user: true };

        let ole_va = 0x0000_7FF8_2000_0000u64;
        let shell_va = 0x0000_7FF8_2100_0000u64;
        let nt_va = 0x0000_7FF8_2200_0000u64;
        let user_va = 0x0000_7FF8_2300_0000u64;
        let shl_va = 0x0000_7FF8_2400_0000u64;
        let crt_va = 0x0000_7FF8_2500_0000u64;
        let data_va = 0x0000_7FF8_4000_0000u64;
        let stack_va = 0x0000_7FF8_5000_0000u64;
        let ret_rip = 0x0000_7FF8_6666_0000u64;

        let flags = PTE_PRESENT | PTE_WRITABLE | PTE_USER;
        pt.map_4k(&mut ram, data_va, 0x6_0000, flags);
        pt.map_4k(&mut ram, stack_va, 0x5_0000, flags);
        for (va_base, pa_base) in [
            (ole_va, 0x10_0000u64),
            (shell_va, 0x11_0000u64),
            (nt_va, 0x12_0000u64),
            (user_va, 0x13_0000u64),
            (shl_va, 0x14_0000u64),
            (crt_va, 0x15_0000u64),
        ] {
            for i in 0..4u64 {
                pt.map_4k(&mut ram, va_base + i * 0x1000, pa_base + i * 0x1000, flags);
            }
        }

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            ole_va,
            "ole32.dll",
            &[("IsEqualGUID", 0x1010, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            shell_va,
            "shell32.dll",
            &[("ILGetSize", 0x1010, None), ("ILFindLastID", 0x1020, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            nt_va,
            "ntdll.dll",
            &[
                ("RtlInitUnicodeString", 0x1010, None),
                ("RtlInitAnsiString", 0x1020, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            user_va,
            "user32.dll",
            &[("SubtractRect", 0x1010, None)],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            shl_va,
            "shlwapi.dll",
            &[
                ("IsEqualGUID", 0x1010, None),
                ("StrCmpNA", 0x1020, None),
                ("StrCmpNW", 0x1030, None),
                ("StrCmpNIA", 0x1040, None),
                ("StrCmpNIW", 0x1050, None),
                ("StrStrA", 0x1060, None),
                ("StrStrW", 0x1070, None),
                ("PathIsRelativeA", 0x1080, None),
                ("PathIsRelativeW", 0x1090, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            crt_va,
            "msvcrt.dll",
            &[
                ("strncmp", 0x1010, None),
                ("wcsncmp", 0x1020, None),
                ("strchr", 0x1030, None),
                ("wcschr", 0x1040, None),
                ("strrchr", 0x1050, None),
                ("wcsrchr", 0x1060, None),
                ("_stricmp", 0x1070, None),
                ("_wcsicmp", 0x1080, None),
            ],
        );

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.install_module_traps(&mut ram, "ole32.dll", ole_va, pt.cr3), 1);
        assert_eq!(bridge.install_module_traps(&mut ram, "shell32.dll", shell_va, pt.cr3), 2);
        assert_eq!(bridge.install_module_traps(&mut ram, "ntdll.dll", nt_va, pt.cr3), 2);
        assert_eq!(bridge.install_module_traps(&mut ram, "user32.dll", user_va, pt.cr3), 1);
        assert_eq!(bridge.install_module_traps(&mut ram, "shlwapi.dll", shl_va, pt.cr3), 9);
        assert_eq!(bridge.install_module_traps(&mut ram, "msvcrt.dll", crt_va, pt.cr3), 8);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let buf_a = data_va;
        let buf_b = data_va + 0x200;
        let out_va = data_va + 0x400;

        let write_w = |ram: &mut FlatRam64, va: u64, s: &str| {
            let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
            for cu in s.encode_utf16() {
                bytes.extend_from_slice(&cu.to_le_bytes());
            }
            bytes.extend_from_slice(&[0, 0]);
            write_va_bytes(ram, pt.cr3, va, &bytes, opts_w);
        };
        let write_rect_mem = |ram: &mut FlatRam64, va: u64, r: [i32; 4]| {
            let mut b = [0u8; 16];
            for (i, v) in r.iter().enumerate() {
                b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
            }
            write_va_bytes(ram, pt.cr3, va, &b, opts_w);
        };
        let read_rect_mem = |ram: &FlatRam64, va: u64| -> [i32; 4] {
            let b = read_va_bytes(ram, pt.cr3, va, 16, opts_r).unwrap();
            [
                i32::from_le_bytes([b[0], b[1], b[2], b[3]]),
                i32::from_le_bytes([b[4], b[5], b[6], b[7]]),
                i32::from_le_bytes([b[8], b[9], b[10], b[11]]),
                i32::from_le_bytes([b[12], b[13], b[14], b[15]]),
            ]
        };

        // IsEqualGUID
        let guid_a: [u8; 16] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
        let mut guid_b = guid_a;
        write_va_bytes(&mut ram, pt.cr3, buf_a, &guid_a, opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, &guid_b, opts_w);
        setup_call(&mut cpu, &mut ram, ole_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        guid_b[15] = 99;
        write_va_bytes(&mut ram, pt.cr3, buf_b, &guid_b, opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        setup_call(&mut cpu, &mut ram, ole_va + 0x1010, ret_rip, rsp, &[0, buf_b]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // ILGetSize & ILFindLastID
        let pidl: [u8; 12] = [6, 0, 1, 2, 3, 4, 4, 0, 5, 6, 0, 0];
        write_va_bytes(&mut ram, pt.cr3, buf_a, &pidl, opts_w);
        setup_call(&mut cpu, &mut ram, shell_va + 0x1010, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 12);
        setup_call(&mut cpu, &mut ram, shell_va + 0x1010, ret_rip, rsp, &[0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        setup_call(&mut cpu, &mut ram, shell_va + 0x1020, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 6);
        setup_call(&mut cpu, &mut ram, shell_va + 0x1020, ret_rip, rsp, &[0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        write_va_bytes(&mut ram, pt.cr3, buf_b, &[0u8, 0u8], opts_w);
        setup_call(&mut cpu, &mut ram, shell_va + 0x1010, ret_rip, rsp, &[buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 2);
        setup_call(&mut cpu, &mut ram, shell_va + 0x1020, ret_rip, rsp, &[buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b);

        // RtlInitUnicodeString & RtlInitAnsiString (16-byte x64 struct)
        write_w(&mut ram, buf_a, "Hello");
        setup_call(&mut cpu, &mut ram, nt_va + 0x1010, ret_rip, rsp, &[out_va, buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        let ustr = read_va_bytes(&ram, pt.cr3, out_va, 16, opts_r).unwrap();
        assert_eq!(u16::from_le_bytes([ustr[0], ustr[1]]), 10);
        assert_eq!(u16::from_le_bytes([ustr[2], ustr[3]]), 12);
        assert_eq!(&ustr[4..8], &[0, 0, 0, 0]);
        assert_eq!(u64::from_le_bytes(ustr[8..16].try_into().unwrap()), buf_a);

        setup_call(&mut cpu, &mut ram, nt_va + 0x1010, ret_rip, rsp, &[out_va, 0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(read_va_bytes(&ram, pt.cr3, out_va, 16, opts_r).unwrap(), vec![0u8; 16]);

        write_va_bytes(&mut ram, pt.cr3, buf_a, b"World\0", opts_w);
        setup_call(&mut cpu, &mut ram, nt_va + 0x1020, ret_rip, rsp, &[out_va, buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        let astr = read_va_bytes(&ram, pt.cr3, out_va, 16, opts_r).unwrap();
        assert_eq!(u16::from_le_bytes([astr[0], astr[1]]), 5);
        assert_eq!(u16::from_le_bytes([astr[2], astr[3]]), 6);
        assert_eq!(&astr[4..8], &[0, 0, 0, 0]);
        assert_eq!(u64::from_le_bytes(astr[8..16].try_into().unwrap()), buf_a);

        // SubtractRect
        write_rect_mem(&mut ram, buf_a, [0, 0, 100, 100]);
        write_rect_mem(&mut ram, buf_b, [0, 0, 100, 40]);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[out_va, buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_rect_mem(&ram, out_va), [0, 40, 100, 100]);

        write_rect_mem(&mut ram, buf_b, [-10, -10, 120, 120]);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[out_va, buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        assert_eq!(read_rect_mem(&ram, out_va), [0, 0, 0, 0]);

        write_rect_mem(&mut ram, buf_b, [10, 10, 50, 50]);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[out_va, buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        assert_eq!(read_rect_mem(&ram, out_va), [0, 0, 100, 100]);

        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[0, buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);

        // StrCmpNA / W / NIA / NIW
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"HelloX\0", opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, b"helloY\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1020, ret_rip, rsp, &[buf_a, buf_b, 5]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1040, ret_rip, rsp, &[buf_a, buf_b, 5]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1040, ret_rip, rsp, &[buf_a, buf_b, 6]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);

        write_w(&mut ram, buf_a, "HelloX");
        write_w(&mut ram, buf_b, "helloY");
        setup_call(&mut cpu, &mut ram, shl_va + 0x1030, ret_rip, rsp, &[buf_a, buf_b, 5]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1050, ret_rip, rsp, &[buf_a, buf_b, 5]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);

        // StrStrA / W
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"hello world\0", opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, b"world\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1060, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 6);
        write_w(&mut ram, buf_a, "hello world");
        write_w(&mut ram, buf_b, "wor");
        setup_call(&mut cpu, &mut ram, shl_va + 0x1070, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 12);

        // PathIsRelativeA / W
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"foo\\bar\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1080, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"\\root\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1080, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"C:\\Win\0", opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1080, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        write_w(&mut ram, buf_b, "");
        setup_call(&mut cpu, &mut ram, shl_va + 0x1090, ret_rip, rsp, &[buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 1);
        write_w(&mut ram, buf_b, "D:rel");
        setup_call(&mut cpu, &mut ram, shl_va + 0x1090, ret_rip, rsp, &[buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);

        // CRT: strncmp, wcsncmp, strchr, wcschr, strrchr, wcsrchr, _stricmp, _wcsicmp
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"abcX\0", opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, b"abcY\0", opts_w);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b, 3]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1010, ret_rip, rsp, &[buf_a, buf_b, 4]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);

        write_w(&mut ram, buf_a, "abcX");
        write_w(&mut ram, buf_b, "abcY");
        setup_call(&mut cpu, &mut ram, crt_va + 0x1020, ret_rip, rsp, &[buf_a, buf_b, 3]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);

        write_va_bytes(&mut ram, pt.cr3, buf_a, b"abacad\0", opts_w);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1030, ret_rip, rsp, &[buf_a, b'c' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 3);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1030, ret_rip, rsp, &[buf_a, 0]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 6);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1050, ret_rip, rsp, &[buf_a, b'a' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 4);

        write_w(&mut ram, buf_b, "abacad");
        setup_call(&mut cpu, &mut ram, crt_va + 0x1040, ret_rip, rsp, &[buf_b, b'c' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b + 6);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1060, ret_rip, rsp, &[buf_b, b'a' as u64]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_b + 8);

        write_va_bytes(&mut ram, pt.cr3, buf_a, b"AbC\0", opts_w);
        write_va_bytes(&mut ram, pt.cr3, buf_b, b"aBc\0", opts_w);
        setup_call(&mut cpu, &mut ram, crt_va + 0x1070, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), 0);
        write_w(&mut ram, buf_a, "AbC");
        write_w(&mut ram, buf_b, "aBd");
        setup_call(&mut cpu, &mut ram, crt_va + 0x1080, ret_rip, rsp, &[buf_a, buf_b]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax) as u32 as i32, -1);
    }

    #[test]
    fn test_char_next_prev_and_path_is_root() {
        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);
        let user_va = 0x0000_7FF8_2000_0000u64;
        let shl_va = 0x0000_7FF8_2010_0000u64;
        let data_va = 0x0000_7FF8_3000_0000u64;
        let stack_va = 0x0000_7FF8_4000_0000u64;
        let ret_rip = 0x0000_7FF8_5000_0000u64;

        let flags = PTE_PRESENT | PTE_WRITABLE | PTE_USER;
        pt.map_4k(&mut ram, data_va, 0x30_0000, flags);
        pt.map_4k(&mut ram, stack_va, 0x31_0000, flags);
        for (va_base, pa_base) in [(user_va, 0x20_0000u64), (shl_va, 0x21_0000u64)] {
            for i in 0..4u64 {
                pt.map_4k(&mut ram, va_base + i * 0x1000, pa_base + i * 0x1000, flags);
            }
        }

        let opts_w = TranslateOptions64 {
            write: true,
            user: true,
        };

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            user_va,
            "user32.dll",
            &[
                ("CharNextA", 0x1010, None),
                ("CharNextW", 0x1020, None),
                ("CharPrevA", 0x1030, None),
                ("CharPrevW", 0x1040, None),
            ],
        );
        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            shl_va,
            "shlwapi.dll",
            &[
                ("PathIsRootA", 0x1010, None),
                ("PathIsRootW", 0x1020, None),
            ],
        );

        let mut bridge = Hle64Bridge::new();
        assert_eq!(bridge.install_module_traps(&mut ram, "user32.dll", user_va, pt.cr3), 4);
        assert_eq!(bridge.install_module_traps(&mut ram, "shlwapi.dll", shl_va, pt.cr3), 2);

        let mut cpu = MockCpu64 {
            cr3: pt.cr3,
            cpl: 3,
            ..Default::default()
        };
        let rsp = stack_va + 0x800;
        let buf_a = data_va;
        let buf_b = data_va + 0x400;

        let write_w = |ram: &mut FlatRam64, va: u64, s: &str| {
            let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
            for cu in s.encode_utf16() {
                bytes.extend_from_slice(&cu.to_le_bytes());
            }
            bytes.extend_from_slice(&[0, 0]);
            write_va_bytes(ram, pt.cr3, va, &bytes, opts_w);
        };

        // CharNextA / CharNextW
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"ab\0", opts_w);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 1);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[buf_a + 2]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 2);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        write_va_bytes(&mut ram, pt.cr3, buf_b, &[0x81, 0x40, 0x00], opts_w);
        setup_call(&mut cpu, &mut ram, user_va + 0x1010, ret_rip, rsp, &[buf_b]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        write_w(&mut ram, buf_a, "ab");
        setup_call(&mut cpu, &mut ram, user_va + 0x1020, ret_rip, rsp, &[buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 2);
        setup_call(&mut cpu, &mut ram, user_va + 0x1020, ret_rip, rsp, &[buf_a + 4]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 4);
        setup_call(&mut cpu, &mut ram, user_va + 0x1020, ret_rip, rsp, &[0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // CharPrevA / CharPrevW
        write_va_bytes(&mut ram, pt.cr3, buf_a, b"abcd\0", opts_w);
        setup_call(&mut cpu, &mut ram, user_va + 0x1030, ret_rip, rsp, &[buf_a, buf_a + 3]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 2);
        setup_call(&mut cpu, &mut ram, user_va + 0x1030, ret_rip, rsp, &[buf_a, buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a);
        setup_call(&mut cpu, &mut ram, user_va + 0x1030, ret_rip, rsp, &[0, buf_a]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        write_va_bytes(&mut ram, pt.cr3, buf_b, &[b'a', 0x82, b'b', 0], opts_w);
        setup_call(&mut cpu, &mut ram, user_va + 0x1030, ret_rip, rsp, &[buf_b, buf_b + 3]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        write_w(&mut ram, buf_a, "abcd");
        setup_call(&mut cpu, &mut ram, user_va + 0x1040, ret_rip, rsp, &[buf_a, buf_a + 6]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a + 4);
        setup_call(&mut cpu, &mut ram, user_va + 0x1040, ret_rip, rsp, &[buf_a, buf_a]);
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.get_reg(Reg64::Rax), buf_a);
        setup_call(&mut cpu, &mut ram, user_va + 0x1040, ret_rip, rsp, &[buf_a, 0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));

        // PathIsRootA / PathIsRootW
        for (s, expect) in [
            ("\\", 1u64),
            ("/", 1),
            ("C:\\", 1),
            ("D:/", 1),
            ("\\\\server\\share", 1),
            ("\\\\server\\share\\", 0),
            ("\\\\server\\share\\dir", 0),
            ("\\\\", 0),
            ("\\\\server", 0),
            ("C:\\Win", 0),
            ("", 0),
        ] {
            let mut bytes = s.as_bytes().to_vec();
            bytes.push(0);
            write_va_bytes(&mut ram, pt.cr3, buf_a, &bytes, opts_w);
            setup_call(&mut cpu, &mut ram, shl_va + 0x1010, ret_rip, rsp, &[buf_a]);
            assert!(bridge.handle_trap(&mut cpu, &mut ram), "PathIsRootA({s:?})");
            assert_eq!(cpu.get_reg(Reg64::Rax), expect, "PathIsRootA({s:?})");

            write_w(&mut ram, buf_b, s);
            setup_call(&mut cpu, &mut ram, shl_va + 0x1020, ret_rip, rsp, &[buf_b]);
            assert!(bridge.handle_trap(&mut cpu, &mut ram), "PathIsRootW({s:?})");
            assert_eq!(cpu.get_reg(Reg64::Rax), expect, "PathIsRootW({s:?})");
        }
        setup_call(&mut cpu, &mut ram, shl_va + 0x1010, ret_rip, rsp, &[0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        setup_call(&mut cpu, &mut ram, shl_va + 0x1020, ret_rip, rsp, &[0]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        write_va_bytes(&mut ram, pt.cr3, buf_a, &[0x81, b'\\', 0], opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1010, ret_rip, rsp, &[buf_a]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
        let oversize = vec![b'a'; 600];
        write_va_bytes(&mut ram, pt.cr3, buf_a, &oversize, opts_w);
        setup_call(&mut cpu, &mut ram, shl_va + 0x1010, ret_rip, rsp, &[buf_a]);
        assert!(!bridge.handle_trap(&mut cpu, &mut ram));
    }

    #[test]
    fn nt52_profile_and_win32k_cursor_traps() {
        assert_eq!(canonical_auto_module_name("win32kbase.sys"), Some("win32kbase.sys"));

        let mut bridge = Hle64TrapTable::new_nt52();
        assert!(bridge.specs.contains_key(&trap_key("ntoskrnl.exe", "KeStallExecutionProcessor")));
        assert!(bridge.specs.contains_key(&trap_key("win32k.sys", "EngSetPointerShape")));
        assert!(bridge.specs.contains_key(&trap_key("win32kfull.sys", "EngMovePointer")));
        assert!(bridge.specs.contains_key(&trap_key("win32kbase.sys", "EngSetPointerShape")));
        assert!(!bridge.specs.contains_key(&trap_key("ntdll.dll", "memcpy")));
        assert!(!bridge.specs.contains_key(&trap_key("ntdll.dll", "NtDelayExecution")));

        let mut ram = FlatRam64::new(0x40_0000);
        let mut pt = PtBuilder::new(0x1_0000);
        let win32k_va = 0xFFFF_F960_0010_0000u64;
        let stack_va = 0xFFFF_F800_0020_0000u64;
        for i in 0..4u64 {
            pt.map_4k(&mut ram, win32k_va + i * 0x1000, 0x10_0000 + i * 0x1000, PTE_PRESENT | PTE_WRITABLE);
        }
        pt.map_4k(&mut ram, stack_va, 0x15_0000, PTE_PRESENT | PTE_WRITABLE);

        write_synthetic_pe64(
            &mut ram,
            pt.cr3,
            win32k_va,
            "win32kbase.sys",
            &[
                ("EngSetPointerShape", 0x1010, None),
                ("EngMovePointer", 0x1020, None),
            ],
        );

        let installed = bridge.install_module_traps(&mut ram, "win32kbase.sys", win32k_va, pt.cr3);
        assert_eq!(installed, 2);

        let mut cpu = MockCpu64 {
            regs: [0; 16],
            rip: 0,
            cr3: pt.cr3,
            cpl: 0,
            gs_base: 0,
        };
        let ret_rip = 0xFFFF_F800_0090_0000u64;
        let rsp = stack_va + 0x800;

        // EngSetPointerShape with mask != 0 and x=120, y=340.
        assert!(write_va_u64(&mut ram, pt.cr3, rsp, ret_rip, TranslateOptions64::default()));
        assert!(write_va_u64(&mut ram, pt.cr3, rsp + 0x28 + 2 * 8, 120, TranslateOptions64::default()));
        assert!(write_va_u64(&mut ram, pt.cr3, rsp + 0x28 + 3 * 8, 340, TranslateOptions64::default()));
        cpu.rip = win32k_va + 0x1010;
        cpu.regs[Reg64::Rsp as usize] = rsp;
        cpu.regs[Reg64::Rcx as usize] = 1; // pso
        cpu.regs[Reg64::Rdx as usize] = 0x1234; // psoMask
        cpu.regs[Reg64::R8 as usize] = 0; // psoColor
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.regs[Reg64::Rax as usize], SPS64_ACCEPT_NOEXCLUDE);
        assert!(bridge.cursor_state().visible);
        assert_eq!(bridge.cursor_state().x, 120);
        assert_eq!(bridge.cursor_state().y, 340);
        assert_eq!(bridge.cursor_state().shape_serial, 1);

        // EngMovePointer with x=-1 hides the software cursor.
        assert!(write_va_u64(&mut ram, pt.cr3, rsp, ret_rip, TranslateOptions64::default()));
        cpu.rip = win32k_va + 0x1020;
        cpu.regs[Reg64::Rsp as usize] = rsp;
        cpu.regs[Reg64::Rcx as usize] = 1;
        cpu.regs[Reg64::Rdx as usize] = (-1i32) as u64;
        cpu.regs[Reg64::R8 as usize] = 0;
        assert!(bridge.handle_trap(&mut cpu, &mut ram));
        assert_eq!(cpu.regs[Reg64::Rax as usize], 0);
        assert!(!bridge.cursor_state().visible);
        assert_eq!(bridge.cursor_state().move_count, 1);
    }
}
