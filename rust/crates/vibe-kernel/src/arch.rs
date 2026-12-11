//! Port I/O, MSRs, control registers and other single-instruction helpers.

use core::arch::asm;

#[inline]
pub unsafe fn outb(port: u16, v: u8) {
    asm!("out dx, al", in("dx") port, in("al") v, options(nomem, nostack, preserves_flags));
}
#[inline]
pub unsafe fn inb(port: u16) -> u8 {
    let v: u8;
    asm!("in al, dx", out("al") v, in("dx") port, options(nomem, nostack, preserves_flags));
    v
}
#[inline]
pub unsafe fn outw(port: u16, v: u16) {
    asm!("out dx, ax", in("dx") port, in("ax") v, options(nomem, nostack, preserves_flags));
}
#[inline]
pub unsafe fn inw(port: u16) -> u16 {
    let v: u16;
    asm!("in ax, dx", out("ax") v, in("dx") port, options(nomem, nostack, preserves_flags));
    v
}
#[inline]
pub unsafe fn outl(port: u16, v: u32) {
    asm!("out dx, eax", in("dx") port, in("eax") v, options(nomem, nostack, preserves_flags));
}
#[inline]
pub unsafe fn inl(port: u16) -> u32 {
    let v: u32;
    asm!("in eax, dx", out("eax") v, in("dx") port, options(nomem, nostack, preserves_flags));
    v
}

#[inline]
pub unsafe fn rdmsr(msr: u32) -> u64 {
    let (lo, hi): (u32, u32);
    asm!("rdmsr", in("ecx") msr, out("eax") lo, out("edx") hi, options(nomem, nostack, preserves_flags));
    ((hi as u64) << 32) | lo as u64
}
#[inline]
pub unsafe fn wrmsr(msr: u32, v: u64) {
    asm!("wrmsr", in("ecx") msr, in("eax") v as u32, in("edx") (v >> 32) as u32, options(nostack, preserves_flags));
}

macro_rules! cr_rw {
    ($read:ident, $write:ident, $reg:literal) => {
        #[inline]
        pub fn $read() -> u64 {
            let v: u64;
            unsafe { asm!(concat!("mov {}, ", $reg), out(reg) v, options(nomem, nostack, preserves_flags)) };
            v
        }
        #[inline]
        pub unsafe fn $write(v: u64) {
            asm!(concat!("mov ", $reg, ", {}"), in(reg) v, options(nostack, preserves_flags));
        }
    };
}
cr_rw!(read_cr0, write_cr0, "cr0");
cr_rw!(read_cr2, _write_cr2, "cr2");
cr_rw!(read_cr3, write_cr3, "cr3");
cr_rw!(read_cr4, write_cr4, "cr4");

#[inline]
pub unsafe fn invlpg(addr: u64) {
    asm!("invlpg [{}]", in(reg) addr, options(nostack, preserves_flags));
}

#[inline]
pub fn rdtsc() -> u64 {
    unsafe { core::arch::x86_64::_rdtsc() }
}

#[inline]
pub fn cpuid(leaf: u32, sub: u32) -> (u32, u32, u32, u32) {
    let r = core::arch::x86_64::__cpuid_count(leaf, sub);
    (r.eax, r.ebx, r.ecx, r.edx)
}

#[inline]
pub fn rflags() -> u64 {
    let f: u64;
    unsafe { asm!("pushfq; pop {}", out(reg) f, options(nomem, preserves_flags)) };
    f
}

#[inline]
pub fn interrupts_enabled() -> bool {
    rflags() & (1 << 9) != 0
}
#[inline]
pub unsafe fn cli() {
    asm!("cli", options(nomem, nostack));
}
#[inline]
pub unsafe fn sti() {
    asm!("sti", options(nomem, nostack));
}
#[inline]
pub fn hlt() {
    unsafe { asm!("hlt", options(nomem, nostack, preserves_flags)) };
}
/// sti; hlt as one pair: an interrupt that arrives between them still wakes the hlt.
#[inline]
pub fn sti_hlt() {
    unsafe { asm!("sti; hlt", options(nomem, nostack)) };
}
#[inline]
pub fn pause() {
    core::hint::spin_loop();
}

pub fn halt_forever() -> ! {
    loop {
        unsafe { cli() };
        hlt();
    }
}

/// Brand string from CPUID 0x80000002..4, for the boot log.
pub fn cpu_brand(out: &mut [u8; 48]) -> &str {
    let (max, _, _, _) = cpuid(0x8000_0000, 0);
    if max < 0x8000_0004 {
        return "unknown";
    }
    for i in 0..3u32 {
        let (a, b, c, d) = cpuid(0x8000_0002 + i, 0);
        for (j, r) in [a, b, c, d].iter().enumerate() {
            out[(i as usize) * 16 + j * 4..(i as usize) * 16 + j * 4 + 4].copy_from_slice(&r.to_le_bytes());
        }
    }
    let end = out.iter().position(|&c| c == 0).unwrap_or(48);
    core::str::from_utf8(&out[..end]).unwrap_or("unknown").trim()
}
