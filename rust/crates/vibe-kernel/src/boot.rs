//! Boot entry points and boot information.
//!
//! Three ways in, one kernel:
//! - Multiboot 1 (QEMU `-kernel`, the BIOS loader in bios/): `_start32` in 32-bit protected
//!   mode, EAX = 0x2BADB002, EBX = info. QEMU loads Multiboot 1 images only, and only 32-bit
//!   ELFs or images with the address fields, so the header carries the address fields and the
//!   build ships a flat binary.
//! - Multiboot 2 (GRUB): `_start32`, EAX = 0x36D76289, EBX = info.
//! - UEFI: efi/ loads the flat image, builds the same bootstrap mapping, writes a Multiboot 2
//!   info block (memory map, GOP framebuffer, RSDP, load base) and jumps to `_start64_high`.
//!
//! `_start32` builds bootstrap page tables (identity and direct map of the low 4 GiB, the
//! kernel at 0xffffffff80000000), enters long mode and jumps to the higher half.

use crate::mm::paging::phys_to_virt;
use core::arch::global_asm;

pub const MB1_MAGIC: u32 = 0x2BAD_B002;
pub const MB2_MAGIC: u32 = 0x36D7_6289;
pub const KERNEL_VMA: u64 = 0xffff_ffff_8000_0000;
pub const KERNEL_LINK_PHYS: u64 = 0x10_0000;

global_asm!(
    r#"
    .section .multiboot, "a"
    .balign 4
mb1_header:
    .long 0x1BADB002
    .long 0x00010003
    .long 0x100000000 - (0x1BADB002 + 0x00010003)
    .long mb1_header
    .long __image_start_phys
    .long __load_end_phys
    .long __bss_end_phys
    .long _start32

    .balign 8
mb2_header:
    .long 0xE85250D6
    .long 0
    .long mb2_header_end - mb2_header
    .long 0x100000000 - (0xE85250D6 + (mb2_header_end - mb2_header))
    .balign 8
    .short 2, 0
    .long 24
    .long mb2_header
    .long __image_start_phys
    .long __load_end_phys
    .long __bss_end_phys
    .balign 8
    .short 3, 0
    .long 12
    .long _start32
    .balign 8
    .short 5, 1
    .long 20
    .long 1024, 768, 32
    .balign 8
    .short 0, 0
    .long 8
mb2_header_end:

    .balign 8
    .global vibe_kernel_header
vibe_kernel_header:
    .ascii "VIBEKRNL"
    .quad _start64_high
    .quad __image_start_phys
    .quad __load_end_phys
    .quad __bss_end_phys

    .section .boot.bss, "aw", @nobits
    .balign 4096
boot_pml4:      .skip 4096
boot_pdpt_low:  .skip 4096
boot_pdpt_high: .skip 4096
boot_pd:        .skip 4096 * 4
boot_stack:     .skip 16384
boot_stack_top:

    .section .boot.data, "aw"
    .balign 8
boot_gdt:
    .quad 0
    .quad 0x00AF9A000000FFFF
    .quad 0x00CF92000000FFFF
boot_gdt_end:
boot_gdtr:
    .short boot_gdt_end - boot_gdt - 1
    .long boot_gdt
boot_msg_nolm:
    .ascii "vibe-kernel: this CPU has no long mode"

    .section .boot.text, "ax"
    .code32
    .global _start32
_start32:
    cli
    cld
    mov edi, eax
    mov esi, ebx
    mov esp, offset boot_stack_top

    mov eax, 0x80000000
    cpuid
    cmp eax, 0x80000001
    jb 90f
    mov eax, 0x80000001
    cpuid
    test edx, 0x20000000
    jz 90f
    mov ebp, edx

    push edi
    mov edi, offset boot_pml4
    mov ecx, 7 * 1024
    xor eax, eax
    rep stosd
    pop edi

    mov eax, offset boot_pdpt_low
    or eax, 3
    mov dword ptr [boot_pml4], eax
    mov dword ptr [boot_pml4 + 256 * 8], eax
    mov eax, offset boot_pdpt_high
    or eax, 3
    mov dword ptr [boot_pml4 + 511 * 8], eax

    mov eax, offset boot_pd
    or eax, 3
    mov dword ptr [boot_pdpt_low], eax
    mov dword ptr [boot_pdpt_high + 510 * 8], eax
    add eax, 4096
    mov dword ptr [boot_pdpt_low + 8], eax
    add eax, 4096
    mov dword ptr [boot_pdpt_low + 16], eax
    add eax, 4096
    mov dword ptr [boot_pdpt_low + 24], eax

    xor ecx, ecx
2:
    mov eax, ecx
    shl eax, 21
    or eax, 0x83
    mov dword ptr [boot_pd + ecx * 8], eax
    inc ecx
    cmp ecx, 2048
    jb 2b

    mov eax, offset boot_pml4
    mov cr3, eax
    mov eax, cr4
    or eax, 0x20
    mov cr4, eax
    mov ecx, 0xC0000080
    rdmsr
    or eax, 0x100
    test ebp, 0x100000
    jz 3f
    or eax, 0x800
3:
    wrmsr
    mov eax, cr0
    or eax, 0x80010001
    mov cr0, eax
    lgdt [boot_gdtr]
    .byte 0xEA
    .long boot_start64_low
    .short 0x08

90:
    mov esi, offset boot_msg_nolm
    mov edi, 0xB8000
    mov ecx, 38
91:
    lodsb
    mov ah, 0x4F
    stosw
    mov dx, 0x3F8
    out dx, al
    loop 91b
92:
    hlt
    jmp 92b

    .code64
boot_start64_low:
    mov ax, 0x10
    mov ds, ax
    mov es, ax
    mov ss, ax
    xor eax, eax
    mov fs, ax
    mov gs, ax
    movabs rax, offset _start64_high
    jmp rax

    .section .text.entry, "ax"
    .global _start64_high
_start64_high:
    cli
    cld
    lea rsp, [rip + kernel_boot_stack_top]
    mov edi, edi
    mov esi, esi
    xor ebp, ebp
    call kmain_entry
93:
    hlt
    jmp 93b

    .section .bss
    .balign 16
kernel_boot_stack:
    .skip 65536
    .global kernel_boot_stack_top
kernel_boot_stack_top:
    .text
"#
);

unsafe extern "C" {
    static __image_start_phys: u8;
    static __load_end_phys: u8;
    static __bss_end_phys: u8;
    pub static __kernel_virt_start: u8;
    pub static __kernel_virt_end: u8;
    pub static __text_start: u8;
    pub static __text_end: u8;
    pub static __rodata_start: u8;
    pub static __rodata_end: u8;
    pub static __data_start: u8;
    pub static __data_end: u8;
}

pub fn sym_addr(s: &u8) -> u64 {
    s as *const u8 as u64
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Proto {
    Multiboot1,
    Multiboot2,
    Unknown,
}

#[derive(Clone, Copy)]
pub struct MemRegion {
    pub base: u64,
    pub len: u64,
    /// Multiboot types: 1 usable, 3 ACPI reclaimable, 4 ACPI NVS, 5 bad, others reserved.
    pub kind: u32,
}

#[derive(Clone, Copy)]
pub struct FbInfo {
    pub addr: u64,
    pub pitch: u32,
    pub width: u32,
    pub height: u32,
    pub bpp: u8,
    pub rpos: u8,
    pub gpos: u8,
    pub bpos: u8,
}

pub const MAX_REGIONS: usize = 128;

pub struct BootInfo {
    pub proto: Proto,
    pub regions: [MemRegion; MAX_REGIONS],
    pub nregions: usize,
    pub fb: Option<FbInfo>,
    pub cmdline: [u8; 256],
    pub cmdline_len: usize,
    pub loader: [u8; 64],
    pub loader_len: usize,
    pub rsdp: [u8; 36],
    pub has_rsdp: bool,
    /// Physical address minus link address of the image (nonzero after a UEFI load).
    pub slide: u64,
    pub efi_system_table: u64,
}

impl BootInfo {
    pub const fn empty() -> Self {
        BootInfo {
            proto: Proto::Unknown,
            regions: [MemRegion { base: 0, len: 0, kind: 0 }; MAX_REGIONS],
            nregions: 0,
            fb: None,
            cmdline: [0; 256],
            cmdline_len: 0,
            loader: [0; 64],
            loader_len: 0,
            rsdp: [0; 36],
            has_rsdp: false,
            slide: 0,
            efi_system_table: 0,
        }
    }

    pub fn cmdline(&self) -> &str {
        core::str::from_utf8(&self.cmdline[..self.cmdline_len]).unwrap_or("")
    }

    pub fn loader(&self) -> &str {
        core::str::from_utf8(&self.loader[..self.loader_len]).unwrap_or("")
    }

    /// `key=value` lookup in the command line.
    pub fn arg(&self, key: &str) -> Option<&str> {
        for word in self.cmdline().split_ascii_whitespace() {
            if let Some(rest) = word.strip_prefix(key) {
                if let Some(v) = rest.strip_prefix('=') {
                    return Some(v);
                }
                if rest.is_empty() {
                    return Some("");
                }
            }
        }
        None
    }

    fn push_region(&mut self, base: u64, len: u64, kind: u32) {
        if len == 0 || self.nregions >= MAX_REGIONS {
            return;
        }
        self.regions[self.nregions] = MemRegion { base, len, kind };
        self.nregions += 1;
    }

    pub fn kernel_phys(&self, virt: u64) -> u64 {
        virt - KERNEL_VMA + self.slide
    }

    /// Physical range of the loaded image including bss.
    pub fn image_phys_range(&self) -> (u64, u64) {
        let start = sym_addr(unsafe { &__image_start_phys }) + self.slide;
        let end = sym_addr(unsafe { &__bss_end_phys }) + self.slide;
        (start, end)
    }
}

unsafe fn rd32(p: u64) -> u32 {
    core::ptr::read_unaligned(phys_to_virt(p) as *const u32)
}
unsafe fn rd64(p: u64) -> u64 {
    core::ptr::read_unaligned(phys_to_virt(p) as *const u64)
}
unsafe fn rd8(p: u64) -> u8 {
    core::ptr::read_volatile(phys_to_virt(p) as *const u8)
}

unsafe fn copy_cstr(p: u64, out: &mut [u8]) -> usize {
    let mut n = 0;
    while n < out.len() {
        let c = rd8(p + n as u64);
        if c == 0 {
            break;
        }
        out[n] = c;
        n += 1;
    }
    n
}

/// Copies everything the kernel needs out of the loader's info block. The block lives in
/// memory the frame allocator will hand out later, so nothing may point into it afterwards.
pub unsafe fn parse(magic: u32, info: u64, bi: &mut BootInfo) {
    match magic {
        MB1_MAGIC => parse_mb1(info, bi),
        MB2_MAGIC => parse_mb2(info, bi),
        _ => bi.proto = Proto::Unknown,
    }
}

unsafe fn parse_mb1(info: u64, bi: &mut BootInfo) {
    bi.proto = Proto::Multiboot1;
    let flags = rd32(info);
    if flags & (1 << 2) != 0 {
        let p = rd32(info + 16) as u64;
        bi.cmdline_len = copy_cstr(p, &mut bi.cmdline);
    }
    if flags & (1 << 9) != 0 {
        let p = rd32(info + 64) as u64;
        bi.loader_len = copy_cstr(p, &mut bi.loader);
    }
    if flags & (1 << 6) != 0 {
        let len = rd32(info + 44) as u64;
        let addr = rd32(info + 48) as u64;
        let mut cur = addr;
        while cur < addr + len {
            let size = rd32(cur) as u64;
            let base = rd64(cur + 4);
            let l = rd64(cur + 12);
            let kind = rd32(cur + 20);
            bi.push_region(base, l, kind);
            cur += size + 4;
            if size == 0 {
                break;
            }
        }
    } else if flags & 1 != 0 {
        let lower = rd32(info + 4) as u64;
        let upper = rd32(info + 8) as u64;
        bi.push_region(0, lower * 1024, 1);
        bi.push_region(0x10_0000, upper * 1024, 1);
    }
    if flags & (1 << 12) != 0 {
        let kind = rd8(info + 109);
        if kind == 1 {
            bi.fb = Some(FbInfo {
                addr: rd64(info + 88),
                pitch: rd32(info + 96),
                width: rd32(info + 100),
                height: rd32(info + 104),
                bpp: rd8(info + 108),
                rpos: rd8(info + 110),
                gpos: rd8(info + 112),
                bpos: rd8(info + 114),
            });
        }
    }
}

unsafe fn parse_mb2(info: u64, bi: &mut BootInfo) {
    bi.proto = Proto::Multiboot2;
    let total = rd32(info) as u64;
    let mut cur = info + 8;
    while cur + 8 <= info + total {
        let ty = rd32(cur);
        let size = rd32(cur + 4) as u64;
        match ty {
            0 => break,
            1 => bi.cmdline_len = copy_cstr(cur + 8, &mut bi.cmdline),
            2 => bi.loader_len = copy_cstr(cur + 8, &mut bi.loader),
            6 => {
                let esz = rd32(cur + 8) as u64;
                let mut e = cur + 16;
                while esz != 0 && e + esz <= cur + size {
                    bi.push_region(rd64(e), rd64(e + 8), rd32(e + 16));
                    e += esz;
                }
            }
            8 => {
                if rd8(cur + 29) == 1 {
                    bi.fb = Some(FbInfo {
                        addr: rd64(cur + 8),
                        pitch: rd32(cur + 16),
                        width: rd32(cur + 20),
                        height: rd32(cur + 24),
                        bpp: rd8(cur + 28),
                        rpos: rd8(cur + 32),
                        gpos: rd8(cur + 34),
                        bpos: rd8(cur + 36),
                    });
                }
            }
            12 => bi.efi_system_table = rd64(cur + 8),
            // the ACPI 2.0 copy (15) wins over the 1.0 copy (14) whatever their order
            14 if bi.has_rsdp => {}
            14 | 15 => {
                let n = if ty == 14 { 20 } else { 36 };
                for i in 0..n {
                    bi.rsdp[i] = rd8(cur + 8 + i as u64);
                }
                bi.has_rsdp = true;
            }
            21 => bi.slide = (rd32(cur + 8) as u64).wrapping_sub(KERNEL_LINK_PHYS),
            _ => {}
        }
        cur = (cur + size + 7) & !7;
    }
}
