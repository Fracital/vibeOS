//! Per-CPU GDT and TSS. The TSS gives the double fault, NMI and machine check handlers
//! their own stacks (IST 1 to 3), so a kernel stack overflow still reaches the dump.

use core::arch::asm;

pub const KCODE: u16 = 0x08;
pub const KDATA: u16 = 0x10;
pub const TSS_SEL: u16 = 0x28;
pub const IST_STACK: usize = 16384;

#[repr(C, packed(4))]
pub struct Tss {
    _r0: u32,
    pub rsp: [u64; 3],
    _r1: u64,
    pub ist: [u64; 7],
    _r2: u64,
    _r3: u16,
    iomap: u16,
}

#[repr(C, align(16))]
pub struct CpuTables {
    gdt: [u64; 7],
    pub tss: Tss,
}

impl CpuTables {
    pub const fn new() -> Self {
        CpuTables {
            gdt: [0; 7],
            tss: Tss { _r0: 0, rsp: [0; 3], _r1: 0, ist: [0; 7], _r2: 0, _r3: 0, iomap: 104 },
        }
    }
}

#[repr(C, packed)]
struct Pointer {
    limit: u16,
    base: u64,
}

/// `ist_tops` are the top addresses of the IST 1..3 stacks.
pub unsafe fn load(t: &'static mut CpuTables, ist_tops: [u64; 3]) {
    t.tss.ist[0] = ist_tops[0];
    t.tss.ist[1] = ist_tops[1];
    t.tss.ist[2] = ist_tops[2];
    let base = &t.tss as *const Tss as u64;
    let limit = (core::mem::size_of::<Tss>() - 1) as u64;
    t.gdt = [
        0,
        0x00AF_9A00_0000_FFFF, // kernel code, 64-bit
        0x00CF_9200_0000_FFFF, // kernel data
        0x00CF_F200_0000_FFFF, // user data
        0x00AF_FA00_0000_FFFF, // user code, 64-bit
        (limit & 0xFFFF) | ((base & 0xFF_FFFF) << 16) | (0x89 << 40) | (((limit >> 16) & 0xF) << 48) | (((base >> 24) & 0xFF) << 56),
        base >> 32,
    ];
    let ptr = Pointer { limit: (7 * 8 - 1) as u16, base: t.gdt.as_ptr() as u64 };
    asm!(
        "lgdt [{p}]",
        "push {cs}",
        "lea {tmp}, [rip + 2f]",
        "push {tmp}",
        "retfq",
        "2:",
        "mov ds, {ds:e}",
        "mov es, {ds:e}",
        "mov ss, {ds:e}",
        "xor {tmp:e}, {tmp:e}",
        "mov fs, {tmp:e}",
        "mov gs, {tmp:e}",
        "ltr {tss:x}",
        p = in(reg) &ptr,
        cs = in(reg) KCODE as u64,
        ds = in(reg) KDATA as u32,
        tss = in(reg) TSS_SEL,
        tmp = out(reg) _,
    );
}
